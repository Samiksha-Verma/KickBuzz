const Prediction = require('../models/Prediction');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const HttpError = require('../utils/httpError');
const {
  ALLOWED_BUCKETS,
  getCurrentOverIndex,
  runsToBucket,
  calculatePredictionPoints,
} = require('../utils/cricket');

function buildCycleFilter(cycle = 1) {
  const safe = Math.max(1, Number(cycle) || 1);
  if (safe === 1) {
    return { $or: [{ cycle: 1 }, { cycle: { $exists: false } }] };
  }
  return { cycle: safe };
}

/**
 * Compute the single next eligible over window for a match.
 * Rules:
 *  - If current over has NOT started yet (0 legal balls and no Wide/No-Ball in it),
 *    currentOver is OPEN and all later overs are UPCOMING.
 *  - As soon as ANY ball (legal, Wide, or No-Ball) is bowled in currentOver,
 *    currentOver is LOCKED, ONLY currentOver + 1 is OPEN, and later overs are UPCOMING.
 *  - Completed matches or innings with no remaining overs have nextEligibleOver: null.
 */
async function getPredictionWindow(matchOrId) {
  const match =
    typeof matchOrId === 'string' ? await Match.findById(matchOrId).lean() : matchOrId;
  if (!match) {
    return null;
  }

  const maxOvers = match.maxOvers || 20;
  const currentInnings = match.currentInnings || 1;
  const currentOver = getCurrentOverIndex(match.legalBalls);
  const matchId = match._id || match.id;

  if (match.status === 'completed' || currentOver >= maxOvers) {
    return {
      currentInnings,
      currentOver,
      currentOverStarted: true,
      nextEligibleOver: null,
      maxOvers,
      matchStatus: match.status,
    };
  }

  const hasBallInCurrentOver = await Ball.exists({
    matchId,
    innings: currentInnings,
    over: currentOver,
    ...buildCycleFilter(match.currentCycle || 1),
  });
  const currentOverStarted =
    Boolean(hasBallInCurrentOver) || (match.legalBalls || 0) > currentOver * 6;

  const candidate = currentOverStarted ? currentOver + 1 : currentOver;
  const nextEligibleOver = candidate < maxOvers ? candidate : null;

  return {
    currentInnings,
    currentOver,
    currentOverStarted,
    nextEligibleOver,
    maxOvers,
    matchStatus: match.status,
  };
}

/**
 * Submit a prediction for the SINGLE next eligible upcoming over.
 * Enforces:
 *  - Exact bucket enum: '0-5', '6-10', '11+'
 *  - Server-authoritative lock once the target over has started (including Wide/No-Ball)
 *  - Advance predictions for future overs beyond the next eligible over are rejected (409)
 *  - Unique (matchId, userId, innings, over) via MongoDB unique index
 */
async function submitPrediction({ matchId, userId, innings, over, bucket }) {
  const cleanInnings = Number(innings);
  const cleanOver = Number(over);
  const cleanBucket = typeof bucket === 'string' ? bucket.trim() : '';

  if (!Number.isInteger(cleanInnings) || cleanInnings < 1 || cleanInnings > 2) {
    throw new HttpError(400, 'innings must be integer 1 or 2');
  }
  if (!Number.isInteger(cleanOver) || cleanOver < 0) {
    throw new HttpError(400, 'over must be a non-negative integer');
  }
  if (!ALLOWED_BUCKETS.includes(cleanBucket)) {
    throw new HttpError(400, `bucket must be one of: ${ALLOWED_BUCKETS.join(', ')}`);
  }

  const match = await Match.findById(matchId);
  if (!match) {
    throw new HttpError(404, 'Match not found');
  }
  if (match.status === 'completed') {
    throw new HttpError(400, 'Cannot submit predictions for a completed match');
  }
  if (cleanOver >= (match.maxOvers || 20)) {
    throw new HttpError(400, `over must be less than ${match.maxOvers || 20}`);
  }

  // Server-authoritative prediction window check:
  if (cleanInnings < match.currentInnings) {
    throw new HttpError(409, `Innings ${cleanInnings} has already concluded`);
  }
  if (cleanInnings > match.currentInnings) {
    throw new HttpError(409, `Predictions for Innings ${cleanInnings} open once that innings begins`);
  }

  const win = await getPredictionWindow(match);
  if (win.nextEligibleOver === null) {
    throw new HttpError(409, 'No upcoming overs remain for predictions in this innings');
  }

  if (cleanOver < win.currentOver) {
    throw new HttpError(409, `Over ${cleanOver} has already completed`);
  }
  if (cleanOver === win.currentOver && win.currentOverStarted) {
    throw new HttpError(409, `Prediction locked: over ${cleanOver} has already started`);
  }
  if (cleanOver > win.nextEligibleOver) {
    throw new HttpError(
      409,
      `Only the next eligible over (Over ${win.nextEligibleOver + 1}) is open for predictions. Future overs cannot be predicted in advance.`
    );
  }

  const currentCycle = match.currentCycle || 1;
  try {
    const prediction = await Prediction.create({
      matchId,
      userId,
      cycle: currentCycle,
      innings: cleanInnings,
      over: cleanOver,
      bucket: cleanBucket,
      actualRuns: null,
      actualBucket: null,
      points: 0,
      status: 'open',
    });
    return prediction.toJSON();
  } catch (err) {
    if (err && err.code === 11000) {
      throw new HttpError(409, 'You have already submitted a prediction for this over');
    }
    throw err;
  }
}

/**
 * Lock all open predictions for an over as soon as its first ball is bowled.
 */
async function lockPredictionsForOver(matchId, innings, over, cycle = null) {
  const effectiveCycle =
    cycle || (await Match.findById(matchId).select('currentCycle').lean())?.currentCycle || 1;
  await Prediction.updateMany(
    { matchId, innings, over, status: 'open', ...buildCycleFilter(effectiveCycle) },
    { $set: { status: 'locked' } }
  );
}

/**
 * Idempotent settlement for a COMPLETED over.
 * Calculates actual total runs (including extras) from persisted Ball documents,
 * maps to bucket ('0-5', '6-10', '11+'), and awards 10 / 3 / 0 points.
 * Only transitions non-settled predictions so points can never be awarded twice.
 */
async function settleOver(matchId, innings, over, cycle = null) {
  const effectiveCycle =
    cycle || (await Match.findById(matchId).select('currentCycle').lean())?.currentCycle || 1;
  const cycleFilter = buildCycleFilter(effectiveCycle);
  const balls = await Ball.find({ matchId, innings, over, ...cycleFilter }).lean();
  const legalCount = balls.filter((b) => b.isLegal).length;

  // Do not settle an incomplete over unless policy explicitly specifies otherwise
  if (legalCount < 6) {
    return { settledCount: 0, skipped: true, reason: 'Over incomplete' };
  }

  const actualRuns = balls.reduce((sum, b) => sum + (Number(b.totalRuns) || 0), 0);
  const actualBucket = runsToBucket(actualRuns);

  const unsettled = await Prediction.find({
    matchId,
    innings,
    over,
    status: { $ne: 'settled' },
    ...cycleFilter,
  });

  if (unsettled.length === 0) {
    return { settledCount: 0, actualRuns, actualBucket };
  }

  const now = new Date();
  let settledCount = 0;

  for (const pred of unsettled) {
    const points = calculatePredictionPoints(pred.bucket, actualBucket);
    const updated = await Prediction.findOneAndUpdate(
      { _id: pred._id, status: { $ne: 'settled' } },
      {
        $set: {
          actualRuns,
          actualBucket,
          points,
          status: 'settled',
          settledAt: now,
        },
      },
      { new: true }
    );
    if (updated) settledCount += 1;
  }

  return { settledCount, actualRuns, actualBucket };
}

/**
 * Get predictions for a given user & match scoped to the active cycle
 * (or an explicitly supplied cycle). Preserves exact response shape.
 */
async function getUserPredictions(matchId, userId, cycle = null) {
  let effectiveCycle = cycle;
  if (effectiveCycle === null || effectiveCycle === undefined) {
    const match = await Match.findById(matchId).select('currentCycle').lean();
    if (!match) return [];
    effectiveCycle = match.currentCycle || 1;
  }

  const preds = await Prediction.find({
    matchId,
    userId,
    ...buildCycleFilter(effectiveCycle),
  })
    .sort({ innings: -1, over: -1 })
    .lean();
  return preds.map((p) => ({
    ...p,
    id: String(p._id),
  }));
}

module.exports = {
  getPredictionWindow,
  submitPrediction,
  lockPredictionsForOver,
  settleOver,
  getUserPredictions,
};
