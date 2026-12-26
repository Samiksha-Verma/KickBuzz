export const SCORECARD_CACHE_KEY = 'krikbuzz_offline_scorecards_v1';
export const MAX_CACHED_BALLS = 250;
export const MAX_CACHED_MATCHES = 5;

function getDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function readAllSnapshots(storage) {
  if (!storage) return {};
  try {
    const raw = storage.getItem(SCORECARD_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      storage.removeItem(SCORECARD_CACHE_KEY);
      return {};
    }
    return parsed;
  } catch {
    try {
      storage.removeItem(SCORECARD_CACHE_KEY);
    } catch {
      // ignore storage cleanup errors
    }
    return {};
  }
}

function writeAllSnapshots(all, storage) {
  if (!storage) return false;
  try {
    storage.setItem(SCORECARD_CACHE_KEY, JSON.stringify(all));
    return true;
  } catch {
    // Handle QuotaExceededError gracefully by trimming oldest entries once
    try {
      const entries = Object.entries(all).sort(
        (a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0)
      );
      const reduced = Object.fromEntries(entries.slice(0, 2));
      storage.setItem(SCORECARD_CACHE_KEY, JSON.stringify(reduced));
      return true;
    } catch {
      return false;
    }
  }
}

export function hasScorecardFields(match) {
  return Boolean(
    match &&
      typeof match === 'object' &&
      Array.isArray(match.battingStats) &&
      Array.isArray(match.bowlingStats)
  );
}

/**
 * Persist a bounded offline scorecard snapshot for a single match.
 * - Keeps at most MAX_CACHED_BALLS (250) most recent balls (sorted ascending by seq).
 * - Keeps at most MAX_CACHED_MATCHES (5) most recently updated match snapshots.
 * - Refuses to overwrite a richer cached snapshot with an incomplete list-projection match.
 * - Safely ignores quota/unavailable storage errors.
 */
export function saveScorecardSnapshot(
  matchId,
  { match, balls = [], commentaries = {} } = {},
  storage = getDefaultStorage()
) {
  if (!matchId || !match || !storage) return null;

  const all = readAllSnapshots(storage);
  const existing = all[String(matchId)];
  if (!hasScorecardFields(match) && existing && hasScorecardFields(existing.match)) {
    return existing;
  }

  const sortedBalls = Array.isArray(balls)
    ? [...balls]
        .filter((b) => b && typeof b.seq === 'number')
        .sort((a, b) => a.seq - b.seq)
        .slice(-MAX_CACHED_BALLS)
    : [];

  const keptSeqs = new Set(sortedBalls.map((b) => b.seq));
  const trimmedCommentaries = {};
  if (commentaries && typeof commentaries === 'object') {
    for (const [seqKey, val] of Object.entries(commentaries)) {
      if (keptSeqs.has(Number(seqKey)) && val && typeof val === 'object') {
        trimmedCommentaries[seqKey] = {
          text: String(val.text || ''),
          source: val.source || 'fallback',
        };
      }
    }
  }

  const lastBallSeq = sortedBalls.length > 0 ? sortedBalls[sortedBalls.length - 1].seq : 0;
  const snapshot = {
    matchId: String(matchId),
    match,
    balls: sortedBalls,
    commentaries: trimmedCommentaries,
    currentCycle: Number(match.currentCycle) || 1,
    lastSeq: Math.max(Number(match.lastSeq) || 0, lastBallSeq),
    savedAt: Date.now(),
  };

  const allUpdated = all;
  allUpdated[String(matchId)] = snapshot;

  // Enforce maximum 5 recent match snapshots (LRU eviction by savedAt)
  const sortedEntries = Object.entries(allUpdated).sort(
    (a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0)
  );
  const bounded = Object.fromEntries(sortedEntries.slice(0, MAX_CACHED_MATCHES));

  writeAllSnapshots(bounded, storage);
  return snapshot;
}

/**
 * Load a previously cached snapshot safely.
 * Returns null if absent or corrupted (removing corrupted entry).
 */
export function loadScorecardSnapshot(matchId, storage = getDefaultStorage()) {
  if (!matchId || !storage) return null;
  const all = readAllSnapshots(storage);
  const entry = all[String(matchId)];
  if (!entry || typeof entry !== 'object' || !entry.match || !Array.isArray(entry.balls)) {
    if (entry !== undefined) {
      delete all[String(matchId)];
      writeAllSnapshots(all, storage);
    }
    return null;
  }
  return entry;
}

export function clearScorecardSnapshot(matchId, storage = getDefaultStorage()) {
  if (!matchId || !storage) return;
  const all = readAllSnapshots(storage);
  if (all[String(matchId)]) {
    delete all[String(matchId)];
    writeAllSnapshots(all, storage);
  }
}

export function formatCacheTimestamp(savedAt) {
  if (!savedAt) return '';
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Merge newly fetched balls with existing state without losing newer live balls
 * or creating duplicate sequence entries.
 */
export function mergeBallsMonotonic(existingBalls = [], incomingBalls = []) {
  const map = new Map();
  for (const b of existingBalls) {
    if (b && typeof b.seq === 'number') map.set(b.seq, b);
  }
  for (const b of incomingBalls) {
    if (b && typeof b.seq === 'number') map.set(b.seq, b);
  }
  return Array.from(map.values()).sort((a, b) => a.seq - b.seq);
}
