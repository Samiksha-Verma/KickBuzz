const ALLOWED_BUCKETS = ['0-5', '6-10', '11+'];

/**
 * Derive cricket over display string from integer legalBalls count.
 * Never store decimal overs as the authoritative source of truth.
 */
function formatOvers(legalBalls) {
  const safe = Math.max(0, Math.floor(Number(legalBalls) || 0));
  const completedOvers = Math.floor(safe / 6);
  const ballsInCurrentOver = safe % 6;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

/**
 * Current 0-indexed over number given integer legalBalls count.
 * 0..5 -> over 0; 6..11 -> over 1; 12..17 -> over 2; etc.
 * A prediction for over N is locked as soon as legalBalls >= N * 6
 * (or as soon as ANY ball in over N has been bowled).
 */
function getCurrentOverIndex(legalBalls) {
  const safe = Math.max(0, Math.floor(Number(legalBalls) || 0));
  return Math.floor(safe / 6);
}

/**
 * Calculate run rate safely from runs and integer legalBalls.
 */
function calculateRunRate(runs, legalBalls) {
  const safeBalls = Math.max(0, Math.floor(Number(legalBalls) || 0));
  if (safeBalls === 0) return '0.00';
  return ((Number(runs) || 0) / (safeBalls / 6)).toFixed(2);
}

/**
 * Map actual integer runs scored in an over to the exact required bucket.
 */
function runsToBucket(runs) {
  const r = Number(runs) || 0;
  if (r <= 5) return '0-5';
  if (r <= 10) return '6-10';
  return '11+';
}

/**
 * Calculate prediction points:
 *  - Exact bucket: 10
 *  - Adjacent bucket: 3
 *  - Non-adjacent bucket: 0
 */
function calculatePredictionPoints(predictedBucket, actualBucket) {
  const pIdx = ALLOWED_BUCKETS.indexOf(predictedBucket);
  const aIdx = ALLOWED_BUCKETS.indexOf(actualBucket);
  if (pIdx === -1 || aIdx === -1) return 0;
  const diff = Math.abs(pIdx - aIdx);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

/**
 * Normalize an extras object and compute its total.
 */
function normalizeExtras(raw = {}) {
  const wide = Math.max(0, Math.floor(Number(raw.wide) || 0));
  const noBall = Math.max(0, Math.floor(Number(raw.noBall) || 0));
  const bye = Math.max(0, Math.floor(Number(raw.bye) || 0));
  const legBye = Math.max(0, Math.floor(Number(raw.legBye) || 0));
  const penalty = Math.max(0, Math.floor(Number(raw.penalty) || 0));
  const total = wide + noBall + bye + legBye + penalty;
  return { wide, noBall, bye, legBye, penalty, total };
}

/**
 * Human-readable ball pill label for the UI.
 */
function getBallDisplayLabel({ runsOffBat = 0, extras = {}, wicket = null }) {
  if (wicket && wicket.isWicket) return 'W';
  if (extras.wide > 0) return extras.wide > 1 ? `${extras.wide}WD` : 'WD';
  if (extras.noBall > 0) return runsOffBat > 0 ? `${runsOffBat + extras.noBall}NB` : 'NB';
  if (extras.legBye > 0) return `${extras.legBye}LB`;
  if (extras.bye > 0) return `${extras.bye}B`;
  return String(runsOffBat);
}

/**
 * Format short initials for avatar badges.
 */
function getInitials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'KB';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

module.exports = {
  ALLOWED_BUCKETS,
  formatOvers,
  getCurrentOverIndex,
  calculateRunRate,
  runsToBucket,
  calculatePredictionPoints,
  normalizeExtras,
  getBallDisplayLabel,
  getInitials,
};
