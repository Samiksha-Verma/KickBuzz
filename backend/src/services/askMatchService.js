const Match = require('../models/Match');
const Ball = require('../models/Ball');
const Commentary = require('../models/Commentary');
const HttpError = require('../utils/httpError');
const gemini = require('./geminiService');
const { formatOvers, calculateRunRate, getCurrentOverIndex } = require('../utils/cricket');

const UNAVAILABLE_MESSAGE =
  'This information is not currently available in the stored match data.';

/**
 * Retrieve authoritative match facts from MongoDB and compute all
 * verifiable cricket statistics purely in backend code.
 */
async function buildVerifiedContext(matchId) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new HttpError(404, 'Match not found');
  }

  const balls = await Ball.find({ matchId }).sort({ seq: 1 }).lean();
  const commentaries = await Commentary.find({ matchId, status: 'completed' })
    .sort({ seq: -1 })
    .limit(10)
    .lean();

  const commentaryBySeq = new Map(commentaries.map((c) => [c.seq, c.text]));

  const currentInnings = match.currentInnings;
  const battingKey = match.battingTeam || (currentInnings === 1 ? 'teamA' : 'teamB');
  const bowlingKey = battingKey === 'teamA' ? 'teamB' : 'teamA';
  const battingTeam = match[battingKey];
  const bowlingTeam = match[bowlingKey];

  const currentOvers = formatOvers(match.legalBalls);
  const currentRunRate = calculateRunRate(match.score, match.legalBalls);

  const inningsBalls = balls.filter((b) => b.innings === currentInnings);
  const lastBall = balls.length > 0 ? balls[balls.length - 1] : null;

  // Group current innings balls by over (0-indexed)
  const overMap = new Map();
  for (const b of inningsBalls) {
    if (!overMap.has(b.over)) {
      overMap.set(b.over, { over: b.over, runs: 0, wickets: 0, legalBalls: 0, balls: [] });
    }
    const entry = overMap.get(b.over);
    entry.runs += b.totalRuns || 0;
    if (b.wicket?.isWicket) entry.wickets += 1;
    if (b.isLegal) entry.legalBalls += 1;
    entry.balls.push(b.displayLabel);
  }

  const oversArray = Array.from(overMap.values()).sort((a, b) => a.over - b.over);
  const completedOversArray = oversArray.filter((o) => o.legalBalls >= 6);
  const lastCompletedOver =
    completedOversArray.length > 0 ? completedOversArray[completedOversArray.length - 1] : null;
  const lastFiveOvers = completedOversArray.slice(-5);
  const lastFiveRuns = lastFiveOvers.reduce((sum, o) => sum + o.runs, 0);
  const lastFiveWickets = lastFiveOvers.reduce((sum, o) => sum + o.wickets, 0);

  // Extras & boundaries in current innings
  const extrasSummary = inningsBalls.reduce(
    (acc, b) => {
      acc.wide += b.extras?.wide || 0;
      acc.noBall += b.extras?.noBall || 0;
      acc.bye += b.extras?.bye || 0;
      acc.legBye += b.extras?.legBye || 0;
      acc.total += b.extras?.total || 0;
      return acc;
    },
    { wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 }
  );
  const fours = inningsBalls.filter((b) => b.runsOffBat === 4).length;
  const sixes = inningsBalls.filter((b) => b.runsOffBat === 6).length;

  // Top batter and best bowler from match snapshot stats (strictly real stored stats)
  const currentBattingStats = (match.battingStats || []).filter((b) => b.innings === currentInnings);
  const currentBowlingStats = (match.bowlingStats || []).filter((b) => b.innings === currentInnings);

  const topBatter =
    currentBattingStats.length > 0
      ? [...currentBattingStats].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]
      : null;

  const bestBowler =
    currentBowlingStats.length > 0
      ? [...currentBowlingStats].sort(
          (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded
        )[0]
      : null;

  // Required run rate if chasing
  let requiredRuns = null;
  let remainingBalls = null;
  let requiredRunRate = null;
  if (currentInnings === 2 && match.target !== null) {
    requiredRuns = Math.max(0, match.target - match.score);
    remainingBalls = Math.max(0, (match.maxOvers || 20) * 6 - match.legalBalls);
    requiredRunRate =
      remainingBalls > 0 ? ((requiredRuns / remainingBalls) * 6).toFixed(2) : null;
  }

  return {
    matchId: match._id,
    name: match.name,
    format: match.format,
    venue: match.venue,
    status: match.status,
    resultText: match.resultText,
    currentInnings,
    battingTeam: battingTeam?.name,
    battingShortName: battingTeam?.shortName,
    bowlingTeam: bowlingTeam?.name,
    bowlingShortName: bowlingTeam?.shortName,
    score: match.score,
    wickets: match.wickets,
    legalBalls: match.legalBalls,
    overs: currentOvers,
    currentOverIndex: getCurrentOverIndex(match.legalBalls),
    runRate: currentRunRate,
    target: match.target,
    requiredRuns,
    remainingBalls,
    requiredRunRate,
    totalBallsStored: balls.length,
    lastSeq: match.lastSeq,
    extras: extrasSummary,
    boundaries: { fours, sixes },
    teamA: {
      name: match.teamA.name,
      shortName: match.teamA.shortName,
      score: match.teamA.score,
      wickets: match.teamA.wickets,
      overs: formatOvers(match.teamA.legalBalls),
    },
    teamB: {
      name: match.teamB.name,
      shortName: match.teamB.shortName,
      score: match.teamB.score,
      wickets: match.teamB.wickets,
      overs: formatOvers(match.teamB.legalBalls),
    },
    lastBall: lastBall
      ? {
          seq: lastBall.seq,
          overText: lastBall.overText,
          batsman: lastBall.batsman,
          bowler: lastBall.bowler,
          totalRuns: lastBall.totalRuns,
          runsOffBat: lastBall.runsOffBat,
          isLegal: lastBall.isLegal,
          displayLabel: lastBall.displayLabel,
          wicket: lastBall.wicket,
          description: lastBall.description,
          commentary: commentaryBySeq.get(lastBall.seq) || null,
        }
      : null,
    lastCompletedOver,
    lastFiveOvers: {
      count: lastFiveOvers.length,
      runs: lastFiveRuns,
      wickets: lastFiveWickets,
      overs: lastFiveOvers.map((o) => ({ overNumber: o.over + 1, runs: o.runs, wickets: o.wickets })),
    },
    topBatter: topBatter
      ? {
          name: topBatter.name,
          runs: topBatter.runs,
          balls: topBatter.balls,
          fours: topBatter.fours,
          sixes: topBatter.sixes,
          isOut: topBatter.isOut,
          strikeRate:
            topBatter.balls > 0 ? ((topBatter.runs / topBatter.balls) * 100).toFixed(2) : '0.00',
        }
      : null,
    bestBowler: bestBowler
      ? {
          name: bestBowler.name,
          wickets: bestBowler.wickets,
          runsConceded: bestBowler.runsConceded,
          overs: formatOvers(bestBowler.legalBalls),
          economy: calculateRunRate(bestBowler.runsConceded, bestBowler.legalBalls),
        }
      : null,
    battingStats: currentBattingStats,
    bowlingStats: currentBowlingStats,
    recentBalls: balls.slice(-12).map((b) => ({
      seq: b.seq,
      overText: b.overText,
      label: b.displayLabel,
      totalRuns: b.totalRuns,
      batsman: b.batsman,
      bowler: b.bowler,
      isWicket: Boolean(b.wicket?.isWicket),
    })),
  };
}

/**
 * Deterministic backend factual answer generator used when Gemini is
 * unavailable or fails grounding checks. Never invents data.
 */
function answerFromVerifiedFacts(question, ctx) {
  const q = question.toLowerCase();

  // No balls bowled yet for event-specific questions
  if (ctx.totalBallsStored === 0) {
    if (/(score|run|wicket|rate|over|ball|who|top|best|batter|bowler|extra|boundar|four|six)/.test(q)) {
      if (/(score|wicket)/.test(q)) {
        return `The current score is ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs. No deliveries have been recorded yet in this match.`;
      }
      return UNAVAILABLE_MESSAGE;
    }
  }

  // Ask about a specific unknown player name check
  const knownNames = new Set([
    ...(ctx.battingStats || []).map((b) => b.name.toLowerCase()),
    ...(ctx.bowlingStats || []).map((b) => b.name.toLowerCase()),
  ]);

  if (/current run rate|\bcrr\b|run rate/.test(q)) {
    if (ctx.legalBalls === 0) {
      return `The current score is ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs, so the current run rate is not yet available (0 legal balls bowled).`;
    }
    const base = `The current run rate is ${ctx.runRate} runs per over (${ctx.battingTeam} ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs).`;
    if (ctx.requiredRunRate !== null) {
      return `${base} Required run rate is ${ctx.requiredRunRate} (${ctx.requiredRuns} runs needed from ${ctx.remainingBalls} balls).`;
    }
    return base;
  }

  if (/required run rate|\brrr\b|target|need/.test(q)) {
    if (ctx.target !== null && ctx.requiredRunRate !== null) {
      return `${ctx.battingTeam} need ${ctx.requiredRuns} runs from ${ctx.remainingBalls} balls to reach the target of ${ctx.target} (required run rate ${ctx.requiredRunRate}).`;
    }
    return UNAVAILABLE_MESSAGE;
  }

  if (/last\s+5\s+overs|last five overs/.test(q)) {
    if (ctx.lastFiveOvers.count === 0) {
      return UNAVAILABLE_MESSAGE;
    }
    return `In the last ${ctx.lastFiveOvers.count} completed over${ctx.lastFiveOvers.count > 1 ? 's' : ''}, ${ctx.battingTeam} scored ${ctx.lastFiveOvers.runs} run${ctx.lastFiveOvers.runs !== 1 ? 's' : ''} for ${ctx.lastFiveOvers.wickets} wicket${ctx.lastFiveOvers.wickets !== 1 ? 's' : ''}.`;
  }

  if (/last over|previous over/.test(q)) {
    if (!ctx.lastCompletedOver) {
      return UNAVAILABLE_MESSAGE;
    }
    const o = ctx.lastCompletedOver;
    return `In the last completed over (Over ${o.over + 1}), ${o.runs} run${o.runs !== 1 ? 's' : ''} were scored and ${o.wickets} wicket${o.wickets !== 1 ? 's' : ''} fell (${o.balls.join(', ')}).`;
  }

  if (/last ball|previous ball|latest ball|recent ball/.test(q)) {
    if (!ctx.lastBall) {
      return UNAVAILABLE_MESSAGE;
    }
    return `Previous ball (#${ctx.lastBall.seq}, ${ctx.lastBall.overText} ov): ${ctx.lastBall.description} Score after delivery: ${ctx.score}/${ctx.wickets}.`;
  }

  if (/top scorer|highest scorer|leading scorer|most runs|best batter|best batsman/.test(q)) {
    if (!ctx.topBatter || ctx.totalBallsStored === 0) return UNAVAILABLE_MESSAGE;
    const b = ctx.topBatter;
    return `${b.name} is the top scorer with ${b.runs}${b.isOut ? '' : '*'} off ${b.balls} balls (${b.fours} fours, ${b.sixes} sixes, SR ${b.strikeRate}).`;
  }

  if (/best bowler|leading bowler|most wickets|bowling figures|top bowler/.test(q)) {
    if (!ctx.bestBowler || ctx.totalBallsStored === 0) return UNAVAILABLE_MESSAGE;
    const b = ctx.bestBowler;
    return `${b.name} has the best bowling figures with ${b.wickets}/${b.runsConceded} in ${b.overs} overs (economy ${b.economy}).`;
  }

  if (/wicket/.test(q)) {
    return `${ctx.wickets} wicket${ctx.wickets !== 1 ? 's' : ''} ${ctx.wickets === 1 ? 'has' : 'have'} fallen in the current innings (${ctx.battingTeam} ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs).`;
  }

  if (/extra|wide|no.?ball|leg.?bye|\bbye\b/.test(q)) {
    const e = ctx.extras;
    return `Total extras in the current innings: ${e.total} (wides: ${e.wide}, no-balls: ${e.noBall}, leg-byes: ${e.legBye}, byes: ${e.bye}).`;
  }

  if (/boundar|four|six/.test(q)) {
    return `In the current innings, ${ctx.battingTeam} have hit ${ctx.boundaries.fours} four${ctx.boundaries.fours !== 1 ? 's' : ''} and ${ctx.boundaries.sixes} six${ctx.boundaries.sixes !== 1 ? 'es' : ''}.`;
  }

  if (/score|status|summary|how is|what happened/.test(q)) {
    let ans = `The current score is ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs (${ctx.battingTeam} vs ${ctx.bowlingTeam}).`;
    if (ctx.legalBalls > 0) ans += ` Current run rate: ${ctx.runRate}.`;
    if (ctx.resultText) ans += ` Result: ${ctx.resultText}.`;
    return ans;
  }

  // Check if user asked about a player present in the scorecard
  for (const name of knownNames) {
    const parts = name.split(' ');
    if (parts.some((p) => p.length > 3 && q.includes(p))) {
      const bat = ctx.battingStats.find((b) => b.name.toLowerCase() === name);
      const bowl = ctx.bowlingStats.find((b) => b.name.toLowerCase() === name);
      const msgs = [];
      if (bat) {
        msgs.push(`${bat.name} has scored ${bat.runs}${bat.isOut ? '' : '*'} off ${bat.balls} balls (${bat.fours}x4, ${bat.sixes}x6).`);
      }
      if (bowl) {
        msgs.push(`${bowl.name} bowling: ${bowl.wickets}/${bowl.runsConceded} in ${formatOvers(bowl.legalBalls)} overs.`);
      }
      if (msgs.length > 0) return msgs.join(' ');
    }
  }

  return UNAVAILABLE_MESSAGE;
}

/**
 * Extract numeric tokens from Gemini's answer and ensure it did not hallucinate
 * numbers that aren't present in the verified database context.
 */
function passesNumericGrounding(answer, ctx) {
  const ctxString = JSON.stringify(ctx);
  const ctxNumbers = new Set(ctxString.match(/\d+(?:\.\d+)?/g) || []);
  // Also allow formatted integers / common small numbers like 0, 1, 2, 3, 4, 5, 6, 10
  ['0', '1', '2', '3', '4', '5', '6', '10', '20'].forEach((n) => ctxNumbers.add(n));
  if (ctx.lastCompletedOver) {
    ctxNumbers.add(String(ctx.lastCompletedOver.over + 1));
  }
  const ansNumbers = answer.match(/\d+(?:\.\d+)?/g) || [];
  for (const num of ansNumbers) {
    if (!ctxNumbers.has(num)) {
      return false;
    }
  }
  return true;
}

/**
 * Strict data-grounded Ask the Match assistant.
 * Returns { answer }.
 */
async function askMatch(matchId, question) {
  const cleanQ = typeof question === 'string' ? question.trim() : '';
  if (!cleanQ) {
    throw new HttpError(400, 'question is required');
  }
  if (cleanQ.length > 500) {
    throw new HttpError(400, 'question must be 500 characters or fewer');
  }

  const ctx = await buildVerifiedContext(matchId);

  if (gemini.isConfigured()) {
    try {
      const systemInstruction = [
        'You are the Krikbuzz Live AI Match Assistant.',
        'STRICT RULES:',
        '1. Answer EXCLUSIVELY using the verified JSON match data provided.',
        '2. NEVER invent scores, wickets, overs, player names, stats, historical records, or events.',
        '3. Do NOT use general cricket knowledge as actual match data.',
        `4. If the requested data is missing or cannot be determined from the JSON, respond EXACTLY with: "${UNAVAILABLE_MESSAGE}"`,
        '5. Keep answers concise, factual, and direct (1-3 sentences).',
      ].join('\n');

      const prompt = [
        `Verified Match Data (from MongoDB):`,
        JSON.stringify(ctx),
        '',
        `User Question: ${cleanQ}`,
      ].join('\n');

      const generated = await gemini.generateText(prompt, {
        timeoutMs: 8000,
        temperature: 0,
        systemInstruction,
      });

      if (passesNumericGrounding(generated, ctx)) {
        return { answer: generated };
      }

      console.warn('[AskMatch] Rejected ungrounded numeric claim from Gemini; falling back to verified backend answer.');
    } catch (err) {
      console.warn('[AskMatch] Gemini error, falling back to verified backend answer:', err.message);
    }
  }

  return { answer: answerFromVerifiedFacts(cleanQ, ctx) };
}

module.exports = {
  askMatch,
  buildVerifiedContext,
  UNAVAILABLE_MESSAGE,
};
