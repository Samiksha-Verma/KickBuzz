import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  saveScorecardSnapshot,
  loadScorecardSnapshot,
  hasScorecardFields,
  mergeBallsMonotonic,
} from '../src/utils/scorecardCache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('Fix 1: useMatchWebSocket respects initialSince on fresh connect and preserves cursor on reconnect', () => {
  const src = fs.readFileSync(path.join(frontendRoot, 'src/hooks/useMatchWebSocket.js'), 'utf8');
  assert.match(src, /initialSince\s*=\s*0/);
  assert.match(src, /if\s*\(!isRetry\s*&&\s*typeof\s+initialSince\s*===\s*'number'\s*&&\s*initialSince\s*>\s*lastSeqRef\.current\)/);
  assert.match(src, /lastSeqRef\.current\s*=\s*initialSince/);
  assert.match(src, /registerSeqs/);
  assert.match(src, /seenSeqsRef\.current\.has\(payload\.seq\)/);
});

test('Fix 1 & 3: LiveMatch waits for fullMatchLoaded before WS, passes activeCycleStartSeq, and paginates ODIs', () => {
  const src = fs.readFileSync(path.join(frontendRoot, 'src/pages/LiveMatch.jsx'), 'utf8');
  // Fresh visitor waits for fullMatchLoaded (has completedCycles) so WS never opens with since=0
  assert.match(src, /const\s+activeCycleStartSeq\s*=\s*useMemo/);
  assert.match(src, /initialSince:\s*activeCycleStartSeq/);
  assert.match(src, /enabled:\s*Boolean\(match\)\s*&&\s*fullMatchLoaded\s*&&\s*!error/);
  // Bounded pagination for 50-over ODI matches (>300 balls)
  assert.match(src, /INITIAL_PAGE_LIMIT\s*=\s*300/);
  assert.match(src, /NEXT_PAGE_LIMIT\s*=\s*500/);
  assert.match(src, /MAX_EXTRA_PAGES\s*=\s*2/);
  assert.match(src, /ballPages\s*===\s*0\s*\?\s*INITIAL_PAGE_LIMIT\s*:\s*NEXT_PAGE_LIMIT/);
  assert.match(src, /commPages\s*===\s*0\s*\?\s*INITIAL_PAGE_LIMIT\s*:\s*NEXT_PAGE_LIMIT/);
  // Switching to cached match clears loading flag
  assert.match(src, /setLoading\(false\)/);
});

test('Fix 2: Global Axios timeout stays 10s, Ask Match & Summary use 15s, Voice keeps 20s', () => {
  const apiSrc = fs.readFileSync(path.join(frontendRoot, 'src/services/api.js'), 'utf8');
  const matchSvcSrc = fs.readFileSync(path.join(frontendRoot, 'src/services/matchService.js'), 'utf8');
  const voiceSvcSrc = fs.readFileSync(path.join(frontendRoot, 'src/services/voiceService.js'), 'utf8');

  assert.match(apiSrc, /timeout:\s*10000/);
  assert.match(matchSvcSrc, /regenerateInningsSummary[\s\S]*?\{\s*timeout:\s*15000\s*\}/);
  assert.match(matchSvcSrc, /askMatchQuestion[\s\S]*?\{\s*timeout:\s*15000\s*\}/);
  assert.match(voiceSvcSrc, /timeout:\s*20000/);
});

test('Fix 4: Offline scorecard cache refuses to overwrite richer snapshot with incomplete contextMatch', () => {
  const storage = createMemoryStorage();
  const fullMatch = {
    id: 'demo',
    currentCycle: 2,
    lastSeq: 120,
    completedCycles: [{ cycle: 1, endSeq: 100 }],
    battingStats: [{ name: 'Virat Kohli', runs: 54, balls: 32, innings: 1 }],
    bowlingStats: [{ name: 'Pat Cummins', wickets: 2, runsConceded: 24, legalBalls: 18, innings: 1 }],
  };
  const balls = [
    { seq: 119, cycle: 2, totalRuns: 1 },
    { seq: 120, cycle: 2, totalRuns: 4 },
  ];
  const comms = {
    119: { text: '1 run', source: 'fallback' },
    120: { text: 'FOUR!', source: 'fallback' },
  };

  assert.equal(hasScorecardFields(fullMatch), true);
  saveScorecardSnapshot('demo', { match: fullMatch, balls, commentaries: comms }, storage);

  // Incomplete list-projection match (missing battingStats & bowlingStats)
  const strippedMatch = { id: 'demo', currentCycle: 2, lastSeq: 121 };
  assert.equal(hasScorecardFields(strippedMatch), false);

  const afterSave = saveScorecardSnapshot(
    'demo',
    { match: strippedMatch, balls: [], commentaries: {} },
    storage
  );
  assert.equal(afterSave.match.battingStats.length, 1);
  assert.equal(afterSave.match.bowlingStats.length, 1);
  assert.equal(afterSave.balls.length, 2);

  const reloaded = loadScorecardSnapshot('demo', storage);
  assert.equal(reloaded.match.battingStats[0].name, 'Virat Kohli');
  assert.equal(reloaded.lastSeq, 120);
  assert.deepEqual(reloaded.balls.map((b) => b.seq), [119, 120]);
});

test('REST/WS boundary merge keeps strict ascending order with zero duplicates across ODI pagination', () => {
  const page1 = Array.from({ length: 300 }, (_, i) => ({ seq: 101 + i, cycle: 2 }));
  const wsDuringRest = [{ seq: 400 }, { seq: 401 }, { seq: 402 }].map((x) => ({ ...x, cycle: 2 }));
  const page2 = Array.from({ length: 320 }, (_, i) => ({ seq: 401 + i, cycle: 2 }));

  let merged = mergeBallsMonotonic([], page1);
  merged = mergeBallsMonotonic(merged, wsDuringRest);
  merged = mergeBallsMonotonic(merged, page2);

  assert.equal(merged.length, 620); // seq 101..720 inclusive (full 50-over ODI scale)
  assert.equal(merged[0].seq, 101);
  assert.equal(merged[merged.length - 1].seq, 720);
  for (let i = 1; i < merged.length; i += 1) {
    assert.ok(merged[i].seq > merged[i - 1].seq, 'Sequences must remain strictly increasing without duplicates');
  }
});
