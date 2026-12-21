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

/**
 * Submit a prediction for an upcoming over.
 * Enforces:
 *  - Exact bucket enum: '0-5', '6-10', '11+'
 *  - Server-authoritative lock once the target over has started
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

  // Server-authoritative prediction lock check:
  // If we're already past that innings, or if we're in that innings and the over has started
  if (cleanInnings < match.currentInnings) {
    throw new HttpError(409, `Innings ${cleanInnings} has already concluded`);
  }
  if (cleanInnings === match.currentInnings) {
    const currentOver = getCurrentOverIndex(match.legalBalls);
    if (cleanOver < currentOver) {
      throw new HttpError(409, `Over ${cleanOver} has already completed`);
    }
    // Check if ANY ball (including illegal wide/no-ball) has been bowled in target over
    const existingBall = await Ball.exists({
      matchId,
      innings: cleanInnings,
      over: cleanOver,
    });
    if (existingBall) {
      throw new HttpError(409, `Prediction locked: over ${cleanOver} has already started`);
    }
    // Also lock if legalBalls already reached over start while simulator is actively starting it
    if (cleanOver === currentOver && match.legalBalls > cleanOver * 6) {
      throw new HttpError(409, `Prediction locked: over ${cleanOver} has already started`);
    }
  }

  try {
    const prediction = await Prediction.create({
      matchId,
      userId,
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
async function lockPredictionsForOver(matchId, innings, over) {
  await Prediction.updateMany(
    { matchId, innings, over, status: 'open' },
    { $set: { status: 'locked' } }
  );
}

/**
 * Idempotent settlement for a COMPLETED over.
 * Calculates actual total runs (including extras) from persisted Ball documents,
 * maps to bucket ('0-5', '6-10', '11+'), and awards 10 / 3 / 0 points.
 * Only transitions non-settled predictions so points can never be awarded twice.
 */
async function settleOver(matchId, innings, over) {
  const balls = await Ball.find({ matchId, innings, over }).lean();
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
 * Get all predictions for a given user & match.
 */
async function getUserPredictions(matchId, userId) {
  const preds = await Prediction.find({ matchId, userId })
    .sort({ innings: -1, over: -1 })
    .lean();
  return preds.map((p) => ({
    ...p,
    id: String(p._id),
  }));
}

module.exports = {
  submitPrediction,
  lockPredictionsForOver,
  settleOver,
  getUserPredictions,
};
