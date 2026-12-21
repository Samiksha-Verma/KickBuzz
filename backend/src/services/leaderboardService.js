const Prediction = require('../models/Prediction');

/**
 * Aggregate leaderboard from persisted settled predictions.
 * Supports specific matchId or 'all' across all matches.
 */
async function getLeaderboard(matchId) {
  const matchStage = { status: 'settled' };
  if (matchId && matchId !== 'all') {
    matchStage.matchId = matchId;
  }

  const rows = await Prediction.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$userId',
        totalPoints: { $sum: '$points' },
        correctPredictions: {
          $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] },
        },
        adjacentPredictions: {
          $sum: { $cond: [{ $eq: ['$points', 3] }, 1, 0] },
        },
        totalPredictions: { $sum: 1 },
      },
    },
    { $sort: { totalPoints: -1, correctPredictions: -1, _id: 1 } },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: '$user' },
    {
      $project: {
        _id: 0,
        userId: { $toString: '$_id' },
        name: '$user.name',
        totalPoints: 1,
        correctPredictions: 1,
        adjacentPredictions: 1,
        totalPredictions: 1,
      },
    },
  ]);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    ...row,
  }));
}

module.exports = { getLeaderboard };
