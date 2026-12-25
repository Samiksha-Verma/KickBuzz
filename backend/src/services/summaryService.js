const Match = require('../models/Match');
const Ball = require('../models/Ball');
const InningsSummary = require('../models/InningsSummary');
const HttpError = require('../utils/httpError');
const gemini = require('./geminiService');
const { formatOvers, calculateRunRate } = require('../utils/cricket');

/**
 * Compute exactly 3 evidence-based highlights from stored Ball and Match records.
 */
function computeFactualHighlights(match, balls, innings) {
  // Determine which team batted in this innings
  let battingKey;
  if (match.currentInnings === innings) {
    battingKey = match.battingTeam || (innings === 1 ? 'teamA' : 'teamB');
  } else if (match.battingTeam) {
    battingKey = match.battingTeam === 'teamA' ? 'teamB' : 'teamA';
  } else {
    battingKey = innings === 1 ? 'teamA' : 'teamB';
  }
  const teamName = match[battingKey]?.name || `Team ${innings}`;
  const inningsBalls = balls.filter((b) => b.innings === innings);

  const batStats = (match.battingStats || []).filter((b) => b.innings === innings);
  const bowlStats = (match.bowlingStats || []).filter((b) => b.innings === innings);

  const topBat =
    batStats.length > 0
      ? [...batStats].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]
      : null;

  const topBowl =
    bowlStats.length > 0
      ? [...bowlStats].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0]
      : null;

  // Find highest-scoring over
  const overTotals = new Map();
  for (const b of inningsBalls) {
    if (!overTotals.has(b.over)) {
      overTotals.set(b.over, { over: b.over, runs: 0, lastSeq: b.seq });
    }
    const entry = overTotals.get(b.over);
    entry.runs += b.totalRuns || 0;
    entry.lastSeq = b.seq;
  }
  const bestOver =
    overTotals.size > 0
      ? Array.from(overTotals.values()).sort((a, b) => b.runs - a.runs)[0]
      : null;

  const highlights = [
    topBat && inningsBalls.length > 0
      ? {
          label: 'BEST BATTING PERFORMANCE',
          title: `${topBat.name} · ${topBat.runs}${topBat.isOut ? '' : '*'} (${topBat.balls})`,
          text: `${topBat.fours} four${topBat.fours !== 1 ? 's' : ''}, ${topBat.sixes} six${topBat.sixes !== 1 ? 'es' : ''} in Innings ${innings}.`,
          seq: inningsBalls.find((b) => b.batsman === topBat.name)?.seq || null,
        }
      : {
          label: 'BEST BATTING PERFORMANCE',
          title: 'Insufficient data',
          text: `No batting deliveries recorded yet for Innings ${innings}.`,
          seq: null,
        },
    topBowl && inningsBalls.length > 0
      ? {
          label: 'BEST BOWLING PERFORMANCE',
          title: `${topBowl.name} · ${topBowl.wickets}/${topBowl.runsConceded} (${formatOvers(topBowl.legalBalls)})`,
          text: `Economy ${calculateRunRate(topBowl.runsConceded, topBowl.legalBalls)} in Innings ${innings}.`,
          seq: inningsBalls.find((b) => b.bowler === topBowl.name && b.wicket?.isWicket)?.seq || null,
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

  const totalRuns = inningsBalls.reduce((s, b) => s + (b.totalRuns || 0), 0);
  const totalWickets = inningsBalls.filter((b) => b.wicket?.isWicket).length;
  const totalLegalBalls = inningsBalls.filter((b) => b.isLegal).length;

  const summaryText =
    inningsBalls.length > 0
      ? `${teamName} scored ${totalRuns}/${totalWickets} in ${formatOvers(totalLegalBalls)} overs (run rate ${calculateRunRate(totalRuns, totalLegalBalls)}) during Innings ${innings}.`
      : `Innings ${innings} has no persisted ball events yet.`;

  return { summaryText, highlights };
}

/**
 * Retrieve or generate an innings summary with EXACTLY 3 evidence-based highlights.
 */
async function getOrGenerateInningsSummary(matchId, innings = 1, { force = false } = {}) {
  const cleanInnings = Number(innings) || 1;
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new HttpError(404, 'Match not found');
  }

  const currentCycle = match.currentCycle || 1;
  const cycleFilter =
    currentCycle === 1
      ? { $or: [{ cycle: 1 }, { cycle: { $exists: false } }] }
      : { cycle: currentCycle };
  const balls = await Ball.find({ matchId, innings: cleanInnings, ...cycleFilter })
    .sort({ seq: 1 })
    .lean();

  if (!force && match.status === 'completed' && balls.length > 0) {
    const existing = await InningsSummary.findOne({ matchId, innings: cleanInnings }).lean();
    if (existing) {
      return existing;
    }
  }

  const { summaryText, highlights } = computeFactualHighlights(match, balls, cleanInnings);

  let finalSummary = summaryText;
  let source = 'computed';

  if (gemini.isConfigured() && balls.length > 0) {
    try {
      const prompt = [
        'Rewrite this factual cricket innings summary in 1-2 crisp broadcast sentences.',
        'Do NOT add any new statistics, scores, or player names beyond the text provided.',
        `Summary: ${summaryText}`,
        `Highlights: ${JSON.stringify(highlights)}`,
      ].join('\n');

      const aiSummary = await gemini.generateText(prompt, { timeoutMs: 6000, temperature: 0.2 });
      if (aiSummary) {
        finalSummary = aiSummary.replace(/\s+/g, ' ').trim();
        source = 'gemini';
      }
    } catch (_err) {
      source = 'computed';
    }
  }

  const saved = await InningsSummary.findOneAndUpdate(
    { matchId, innings: cleanInnings },
    {
      $set: {
        summary: finalSummary,
        highlights,
        source,
      },
    },
    { upsert: true, new: true }
  ).lean();

  return saved;
}

module.exports = {
  getOrGenerateInningsSummary,
  computeFactualHighlights,
};
