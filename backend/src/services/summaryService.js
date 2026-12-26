const Match = require('../models/Match');
const Ball = require('../models/Ball');
const InningsSummary = require('../models/InningsSummary');
const HttpError = require('../utils/httpError');
const gemini = require('./geminiService');
const { formatOvers, calculateRunRate } = require('../utils/cricket');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');

/**
 * In-process deduplication map so concurrent triggers for the same
 * (matchId, cycle, innings) coalesce into a single generation pass.
 */
const inFlightSummaries = new Map();

function buildCycleFilter(cycle = 1) {
  const safe = Math.max(1, Number(cycle) || 1);
  if (safe === 1) {
    return { $or: [{ cycle: 1 }, { cycle: { $exists: false } }] };
  }
  return { cycle: safe };
}

function resolveBattingTeamName(match, innings, cycle) {
  const matchCycle = match.currentCycle || 1;
  if (cycle < matchCycle && Array.isArray(match.completedCycles)) {
    const past = match.completedCycles.find((c) => c.cycle === cycle);
    if (past) {
      return innings === 1
        ? past.teamA?.name || match.teamA?.name || 'Team 1'
        : past.teamB?.name || match.teamB?.name || 'Team 2';
    }
  }

  let battingKey;
  if (match.currentInnings === innings) {
    battingKey = match.battingTeam || (innings === 1 ? 'teamA' : 'teamB');
  } else if (match.battingTeam) {
    battingKey = match.battingTeam === 'teamA' ? 'teamB' : 'teamA';
  } else {
    battingKey = innings === 1 ? 'teamA' : 'teamB';
  }
  return match[battingKey]?.name || `Team ${innings}`;
}

/**
 * Compute authoritative innings stats and EXACTLY 3 evidence-based highlights
 * directly from persisted Ball records (never stale or cross-cycle match stats).
 */
function computeFactualHighlights(match, balls, innings, cycle = null) {
  const effectiveCycle = cycle || match.currentCycle || 1;
  const teamName = resolveBattingTeamName(match, innings, effectiveCycle);
  const inningsBalls = balls.filter((b) => b.innings === innings);

  const batterMap = new Map();
  const bowlerMap = new Map();
  const overTotals = new Map();

  let totalRuns = 0;
  let totalWickets = 0;
  let totalLegalBalls = 0;

  for (const b of inningsBalls) {
    const runs = Number(b.totalRuns) || 0;
    const batRuns = Number(b.runsOffBat) || 0;
    const wide = Number(b.extras?.wide) || 0;
    const noBall = Number(b.extras?.noBall) || 0;
    const isWicket = Boolean(b.wicket?.isWicket);
    const isLegal = Boolean(b.isLegal);

    totalRuns += runs;
    if (isWicket) totalWickets += 1;
    if (isLegal) totalLegalBalls += 1;

    // Authoritative batter aggregation from Ball records
    const batterName = b.batsman || 'Batter';
    if (!batterMap.has(batterName)) {
      batterMap.set(batterName, {
        name: batterName,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        isOut: false,
        firstSeq: b.seq,
      });
    }
    const bat = batterMap.get(batterName);
    bat.runs += batRuns;
    if (wide === 0) bat.balls += 1;
    if (batRuns === 4) bat.fours += 1;
    if (batRuns === 6) bat.sixes += 1;
    if (isWicket && (b.wicket?.playerOut || batterName) === batterName) {
      bat.isOut = true;
    }

    // Authoritative bowler aggregation from Ball records
    const bowlerName = b.bowler || 'Bowler';
    if (!bowlerMap.has(bowlerName)) {
      bowlerMap.set(bowlerName, {
        name: bowlerName,
        legalBalls: 0,
        runsConceded: 0,
        wickets: 0,
        wicketSeq: null,
        firstSeq: b.seq,
      });
    }
    const bowl = bowlerMap.get(bowlerName);
    if (isLegal) bowl.legalBalls += 1;
    bowl.runsConceded += batRuns + wide + noBall;
    if (isWicket && b.wicket?.kind !== 'run out') {
      bowl.wickets += 1;
      if (bowl.wicketSeq === null) bowl.wicketSeq = b.seq;
    }

    // Highest-scoring over
    if (!overTotals.has(b.over)) {
      overTotals.set(b.over, { over: b.over, runs: 0, lastSeq: b.seq });
    }
    const ov = overTotals.get(b.over);
    ov.runs += runs;
    ov.lastSeq = b.seq;
  }

  // Handle run-outs of non-striker cleanly
  for (const b of inningsBalls) {
    if (b.wicket?.isWicket && b.wicket.playerOut && batterMap.has(b.wicket.playerOut)) {
      batterMap.get(b.wicket.playerOut).isOut = true;
    }
  }

  const topBat =
    batterMap.size > 0
      ? Array.from(batterMap.values()).sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]
      : null;

  const topBowl =
    bowlerMap.size > 0
      ? Array.from(bowlerMap.values()).sort(
          (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded
        )[0]
      : null;

  const bestOver =
    overTotals.size > 0
      ? Array.from(overTotals.values()).sort((a, b) => b.runs - a.runs || a.over - b.over)[0]
      : null;

  const overs = formatOvers(totalLegalBalls);
  const runRate = calculateRunRate(totalRuns, totalLegalBalls);

  const highlights = [
    topBat
      ? {
          label: 'BEST BATTING PERFORMANCE',
          title: `${topBat.name} · ${topBat.runs}${topBat.isOut ? '' : '*'} (${topBat.balls})`,
          text: `${topBat.fours} four${topBat.fours !== 1 ? 's' : ''}, ${topBat.sixes} six${topBat.sixes !== 1 ? 'es' : ''} in Innings ${innings}.`,
          seq: topBat.firstSeq || null,
        }
      : {
          label: 'BEST BATTING PERFORMANCE',
          title: 'Insufficient data',
          text: `No batting deliveries recorded yet for Innings ${innings}.`,
          seq: null,
        },
    topBowl
      ? {
          label: 'BEST BOWLING PERFORMANCE',
          title: `${topBowl.name} · ${topBowl.wickets}/${topBowl.runsConceded} (${formatOvers(topBowl.legalBalls)})`,
          text: `Economy ${calculateRunRate(topBowl.runsConceded, topBowl.legalBalls)} in Innings ${innings}.`,
          seq: topBowl.wicketSeq || topBowl.firstSeq || null,
        }
      : {
          label: 'BEST BOWLING PERFORMANCE',
          title: 'Insufficient data',
          text: `No bowling deliveries recorded yet for Innings ${innings}.`,
          seq: null,
        },
    bestOver
      ? {
          label: 'MOST PRODUCTIVE OVER',
          title: `Over ${bestOver.over + 1} · ${bestOver.runs} run${bestOver.runs !== 1 ? 's' : ''}`,
          text: `${teamName}'s highest-scoring over in Innings ${innings}.`,
          seq: bestOver.lastSeq,
        }
      : {
          label: 'MOST PRODUCTIVE OVER',
          title: 'Insufficient data',
          text: `No overs have been recorded yet for Innings ${innings}.`,
          seq: null,
        },
  ];

  const summaryText =
    inningsBalls.length > 0
      ? `${teamName} scored ${totalRuns}/${totalWickets} in ${overs} overs (run rate ${runRate}) during Innings ${innings}.`
      : `Innings ${innings} has no persisted ball events yet.`;

  return {
    summaryText,
    highlights,
    stats: {
      teamName,
      totalRuns,
      totalWickets,
      totalLegalBalls,
      overs,
      runRate,
      ballCount: inningsBalls.length,
    },
  };
}

/**
 * Reject AI-generated summaries that introduce numeric claims absent from the
 * verified computed facts (prevents hallucinated scores, overs, or averages).
 */
function passesNumericGrounding(candidateText, verifiedData) {
  const allowed = new Set();
  const addNums = (str) => {
    const matches = String(str || '').match(/\d+(?:\.\d+)?/g) || [];
    for (const m of matches) {
      allowed.add(m);
      if (m.includes('.')) {
        allowed.add(String(Number(m)));
      }
    }
  };
  addNums(JSON.stringify(verifiedData));
  ['1', '2', '3'].forEach((n) => allowed.add(n));

  const candidateNums = String(candidateText || '').match(/\d+(?:\.\d+)?/g) || [];
  for (const num of candidateNums) {
    if (allowed.has(num)) continue;
    if (num.includes('.') && allowed.has(String(Number(num)))) continue;
    return false;
  }
  return true;
}

/**
 * Read-only lookup for GET /api/matches/:id/summary.
 * - Never writes to MongoDB or calls Gemini.
 * - Never returns a stale summary from an earlier cycle.
 * - Returns persisted summary if available for (matchId, targetCycle, innings),
 *   else returns a transient computed preview (persisted: false) if balls exist,
 *   else returns null.
 */
async function getInningsSummary(matchId, innings = 1, { cycle = null } = {}) {
  const cleanInnings = Number(innings);
  if (!Number.isInteger(cleanInnings) || cleanInnings < 1 || cleanInnings > 2) {
    throw new HttpError(400, 'innings must be integer 1 or 2');
  }

  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new HttpError(404, 'Match not found');
  }

  const targetCycle =
    cycle !== null && cycle !== undefined && cycle !== ''
      ? Number(cycle)
      : match.currentCycle || 1;
  if (!Number.isInteger(targetCycle) || targetCycle < 1) {
    throw new HttpError(400, 'cycle must be a positive integer');
  }

  const existing = await InningsSummary.findOne({
    matchId,
    innings: cleanInnings,
    ...buildCycleFilter(targetCycle),
  }).lean();

  if (existing) {
    return {
      ...existing,
      cycle: existing.cycle || targetCycle,
      persisted: true,
    };
  }

  // No persisted summary for this cycle yet — compute read-only preview ONLY if current-cycle balls exist
  const balls = await Ball.find({
    matchId,
    innings: cleanInnings,
    ...buildCycleFilter(targetCycle),
  })
    .sort({ seq: 1 })
    .lean();

  if (balls.length === 0) {
    return null;
  }

  const { summaryText, highlights } = computeFactualHighlights(
    match,
    balls,
    cleanInnings,
    targetCycle
  );

  return {
    matchId,
    cycle: targetCycle,
    innings: cleanInnings,
    summary: summaryText,
    highlights,
    source: 'computed',
    persisted: false,
  };
}

/**
 * Retrieve or generate & persist an innings summary with EXACTLY 3 highlights.
 * - Coalesces concurrent triggers via `inFlightSummaries` per (matchId, cycle, innings).
 * - When `ifNotExists: true` (automatic innings-end trigger), never overwrites an
 *   already-persisted summary for the same (matchId, cycle, innings).
 * - Validates Gemini output against verified numeric stats; rejects hallucinations.
 * - Broadcasts `summary_ready` over WebSocket (and Redis Pub/Sub via G1) without
 *   affecting ball sequence numbers or replay buffers.
 */
async function getOrGenerateInningsSummary(
  matchId,
  innings = 1,
  { force = false, cycle = null, ifNotExists = false } = {}
) {
  const cleanInnings = Number(innings);
  if (!Number.isInteger(cleanInnings) || cleanInnings < 1 || cleanInnings > 2) {
    throw new HttpError(400, 'innings must be integer 1 or 2');
  }

  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new HttpError(404, 'Match not found');
  }

  const targetCycle =
    cycle !== null && cycle !== undefined && cycle !== ''
      ? Number(cycle)
      : match.currentCycle || 1;
  if (!Number.isInteger(targetCycle) || targetCycle < 1) {
    throw new HttpError(400, 'cycle must be a positive integer');
  }

  const lockKey = `${matchId}:${targetCycle}:${cleanInnings}`;
  if (inFlightSummaries.has(lockKey)) {
    return inFlightSummaries.get(lockKey);
  }

  const task = (async () => {
    const cycleFilter = buildCycleFilter(targetCycle);
    const existing = await InningsSummary.findOne({
      matchId,
      innings: cleanInnings,
      ...cycleFilter,
    }).lean();

    if (existing && (ifNotExists || (!force && match.status === 'completed'))) {
      return { ...existing, cycle: existing.cycle || targetCycle };
    }

    const balls = await Ball.find({
      matchId,
      innings: cleanInnings,
      ...cycleFilter,
    })
      .sort({ seq: 1 })
      .lean();

    const { summaryText, highlights, stats } = computeFactualHighlights(
      match,
      balls,
      cleanInnings,
      targetCycle
    );

    let finalSummary = summaryText;
    let source = 'computed';

    if (gemini.isConfigured() && gemini.isAvailable() && balls.length > 0) {
      try {
        const prompt = [
          'Rewrite this factual cricket innings summary in 1-2 crisp broadcast sentences.',
          'STRICT RULES:',
          '- Use ONLY the facts, numbers, and names provided below.',
          '- Do NOT invent partnerships, turning points, shots, scores, overs, or player stats.',
          `Summary: ${summaryText}`,
          `Highlights: ${JSON.stringify(highlights)}`,
        ].join('\n');

        const aiSummary = await gemini.generateText(prompt, {
          timeoutMs: 6000,
          temperature: 0.2,
        });
        const cleaned = aiSummary ? aiSummary.replace(/\s+/g, ' ').trim() : '';
        if (
          cleaned &&
          passesNumericGrounding(cleaned, { summaryText, highlights, stats, innings: cleanInnings })
        ) {
          finalSummary = cleaned;
          source = 'gemini';
        } else if (cleaned) {
          console.warn(
            `[Summary] Rejected ungrounded numeric claim from Gemini for ${matchId} c${targetCycle} i${cleanInnings}; using computed fallback.`
          );
          source = 'computed';
        }
      } catch (_err) {
        source = 'computed';
      }
    }

    let saved;
    if (ifNotExists) {
      // Idempotent insert-only upsert so repeated/restarted innings-end events never duplicate or overwrite
      try {
        saved = await InningsSummary.findOneAndUpdate(
          { matchId, cycle: targetCycle, innings: cleanInnings },
          {
            $setOnInsert: {
              matchId,
              cycle: targetCycle,
              innings: cleanInnings,
              summary: finalSummary,
              highlights,
              source,
            },
          },
          { upsert: true, new: true }
        ).lean();
      } catch (err) {
        if (err && err.code === 11000) {
          saved = await InningsSummary.findOne({
            matchId,
            cycle: targetCycle,
            innings: cleanInnings,
          }).lean();
        } else {
          throw err;
        }
      }
    } else {
      saved = await InningsSummary.findOneAndUpdate(
        { matchId, cycle: targetCycle, innings: cleanInnings },
        {
          $set: {
            cycle: targetCycle,
            summary: finalSummary,
            highlights,
            source,
          },
        },
        { upsert: true, new: true }
      ).lean();
    }

    const payload = { ...saved, cycle: saved.cycle || targetCycle };

    // Notify subscribed WS clients (and remote instances via G1 Redis Pub/Sub).
    // Uses event type 'summary_ready' so ball sequence numbers and replay buffers are untouched.
    if (balls.length > 0) {
      matchSubscriptions.broadcast(matchId, {
        type: 'summary_ready',
        matchId,
        cycle: targetCycle,
        innings: cleanInnings,
        summary: payload,
      });
    }

    return payload;
  })();

  inFlightSummaries.set(lockKey, task);
  try {
    return await task;
  } finally {
    if (inFlightSummaries.get(lockKey) === task) {
      inFlightSummaries.delete(lockKey);
    }
  }
}

module.exports = {
  getInningsSummary,
  getOrGenerateInningsSummary,
  computeFactualHighlights,
  passesNumericGrounding,
};
