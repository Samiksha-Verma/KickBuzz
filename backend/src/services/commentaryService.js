const Commentary = require('../models/Commentary');
const gemini = require('./geminiService');
const { formatOvers } = require('../utils/cricket');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');

/**
 * Resolve the exact batting and bowling teams for a specific ballEvent's innings.
 * Handles:
 *  - Normal in-progress Innings 1 or 2 (matches matchSnapshot.currentInnings)
 *  - Final ball of Innings 1 when matchSnapshot has ALREADY transitioned to currentInnings: 2
 *  - Swapped toss/batting order where teamB bats first
 */
function resolveInningsTeams(ballEvent, matchSnapshot) {
  const snapshotBattingKey =
    matchSnapshot?.battingTeam === 'teamA' || matchSnapshot?.battingTeam === 'teamB'
      ? matchSnapshot.battingTeam
      : null;

  let battingKey;
  if (snapshotBattingKey) {
    if (
      typeof matchSnapshot?.currentInnings === 'number' &&
      typeof ballEvent?.innings === 'number' &&
      matchSnapshot.currentInnings !== ballEvent.innings
    ) {
      // Snapshot already moved to the other innings (e.g., final ball of Innings 1)
      battingKey = snapshotBattingKey === 'teamA' ? 'teamB' : 'teamA';
    } else {
      battingKey = snapshotBattingKey;
    }
  } else {
    battingKey = ballEvent?.innings === 2 ? 'teamB' : 'teamA';
  }

  const bowlingKey = battingKey === 'teamA' ? 'teamB' : 'teamA';
  const batObj = matchSnapshot?.[battingKey] || {};
  const bowlObj = matchSnapshot?.[bowlingKey] || {};

  return {
    battingTeamKey: battingKey,
    bowlingTeamKey: bowlingKey,
    battingTeam: {
      name: batObj.name || '',
      shortName: batObj.shortName || '',
    },
    bowlingTeam: {
      name: bowlObj.name || '',
      shortName: bowlObj.shortName || '',
    },
  };
}

/**
 * Build strictly grounded commentary facts and prompt for Gemini with explicit
 * battingTeam / bowlingTeam separation.
 */
function buildCommentaryPrompt(ballEvent, matchSnapshot) {
  const matchId = ballEvent.matchId;
  const teams = resolveInningsTeams(ballEvent, matchSnapshot);
  const battingScore = `${ballEvent.scoreAfter}/${ballEvent.wicketsAfter}`;

  const facts = {
    match: matchSnapshot?.name || matchId,
    innings: ballEvent.innings,
    over: ballEvent.overText,
    battingTeam: teams.battingTeam.name,
    battingTeamShort: teams.battingTeam.shortName,
    bowlingTeam: teams.bowlingTeam.name,
    bowlingTeamShort: teams.bowlingTeam.shortName,
    batter: ballEvent.batsman,
    bowler: ballEvent.bowler,
    runsOffBat: ballEvent.runsOffBat,
    extras: ballEvent.extras,
    totalRuns: ballEvent.totalRuns,
    isLegal: ballEvent.isLegal,
    wicket: ballEvent.wicket,
    battingTeamScoreAfter: battingScore,
    scoreAfter: battingScore,
  };

  const prompt = [
    'Write EXACTLY ONE short, crisp cricket commentary line (under 22 words) for this delivery.',
    'STRICT RULES:',
    '- Use ONLY the facts below. Do NOT invent shots, speeds, players, or numbers not present in the facts.',
    `- BATTING team is "${facts.battingTeam}" (${facts.battingTeamShort}). Batter "${facts.batter}" plays for ${facts.battingTeam}. The score ${battingScore} belongs ONLY to ${facts.battingTeam}.`,
    `- BOWLING team is "${facts.bowlingTeam}" (${facts.bowlingTeamShort}). Bowler "${facts.bowler}" plays for ${facts.bowlingTeam}.`,
    `- NEVER confuse or swap the batting team and bowling team. NEVER attribute the score ${battingScore} to ${facts.bowlingTeam}.`,
    `Facts: ${JSON.stringify(facts)}`,
  ].join('\n');

  return { facts, prompt, teams };
}

/**
 * Deterministic factual fallback commentary derived ONLY from persisted ball facts.
 */
function buildFactualCommentary(ballEvent, matchSnapshot) {
  const overLabel = ballEvent.overText || formatOvers(ballEvent.legalBallsAfter);
  const scoreLabel = `${ballEvent.scoreAfter}/${ballEvent.wicketsAfter}`;
  const { battingTeam } = resolveInningsTeams(ballEvent, matchSnapshot);
  const teamShort = battingTeam.shortName || battingTeam.name || '';
  const scoreWithTeam = `${teamShort ? teamShort + ' ' : ''}${scoreLabel}`;

  if (ballEvent.wicket && ballEvent.wicket.isWicket) {
    return `${overLabel}: WICKET! ${ballEvent.wicket.playerOut || ballEvent.batsman} is out (${ballEvent.wicket.kind}) off ${ballEvent.bowler}. ${scoreWithTeam}.`;
  }
  if (ballEvent.extras?.wide > 0) {
    return `${overLabel}: Wide ball from ${ballEvent.bowler}. ${ballEvent.extras.wide} extra added, ${scoreWithTeam}.`;
  }
  if (ballEvent.extras?.noBall > 0) {
    return `${overLabel}: No ball by ${ballEvent.bowler}, ${ballEvent.totalRuns} run${ballEvent.totalRuns !== 1 ? 's' : ''} added. ${scoreWithTeam}.`;
  }
  if (ballEvent.extras?.legBye > 0) {
    return `${overLabel}: ${ballEvent.extras.legBye} leg bye${ballEvent.extras.legBye > 1 ? 's' : ''} taken. ${scoreWithTeam}.`;
  }
  if (ballEvent.extras?.bye > 0) {
    return `${overLabel}: ${ballEvent.extras.bye} bye${ballEvent.extras.bye > 1 ? 's' : ''} added. ${scoreWithTeam}.`;
  }
  if (ballEvent.runsOffBat === 6) {
    return `${overLabel}: SIX! ${ballEvent.batsman} launches ${ballEvent.bowler} over the ropes. ${scoreWithTeam}.`;
  }
  if (ballEvent.runsOffBat === 4) {
    return `${overLabel}: FOUR! ${ballEvent.batsman} finds the fence off ${ballEvent.bowler}. ${scoreWithTeam}.`;
  }
  if (ballEvent.runsOffBat === 0) {
    return `${overLabel}: Dot ball. Tight delivery from ${ballEvent.bowler} to ${ballEvent.batsman}. ${scoreWithTeam}.`;
  }
  return `${overLabel}: ${ballEvent.batsman} takes ${ballEvent.runsOffBat} run${ballEvent.runsOffBat > 1 ? 's' : ''} off ${ballEvent.bowler}. ${scoreWithTeam}.`;
}

/**
 * Trigger asynchronous, non-blocking commentary generation for a persisted ball.
 * Guarantees:
 *  - Never blocks scoring, persistence, or WebSocket ball broadcast.
 *  - Unique (matchId, seq) prevents duplicate commentary rows.
 *  - Graceful fallback when Gemini is unavailable/times out.
 */
function generateCommentaryAsync(ballEvent, matchSnapshot) {
  setImmediate(async () => {
    const matchId = ballEvent.matchId;
    const seq = ballEvent.seq;
    try {
      // Reserve unique (matchId, seq) slot; skip if already generated
      const existing = await Commentary.findOne({ matchId, seq }).lean();
      if (existing && existing.status === 'completed') return;

      let text = '';
      let source = 'fallback';

      if (gemini.isConfigured()) {
        try {
          const { prompt } = buildCommentaryPrompt(ballEvent, matchSnapshot);

          text = await gemini.generateText(prompt, {
            timeoutMs: 7000,
            temperature: 0.4,
          });
          // Ensure single line & clean length
          text = text.replace(/\s+/g, ' ').trim();
          if (text.length > 220) text = text.slice(0, 217) + '...';
          source = 'gemini';
        } catch (err) {
          console.warn(`[Commentary] Gemini failed for ${matchId}#${seq}, using factual fallback:`, err.message);
          text = buildFactualCommentary(ballEvent, matchSnapshot);
          source = 'fallback';
        }
      } else {
        text = buildFactualCommentary(ballEvent, matchSnapshot);
        source = 'fallback';
      }

      const saved = await Commentary.findOneAndUpdate(
        { matchId, seq },
        {
          $set: {
            text,
            status: 'completed',
            source,
          },
        },
        { upsert: true, new: true }
      );

      // Push asynchronous commentary update to subscribed WS clients
      matchSubscriptions.broadcast(matchId, {
        type: 'commentary',
        matchId,
        seq,
        text: saved.text,
        source: saved.source,
        createdAt: saved.createdAt,
      });
    } catch (err) {
      // Ignore duplicate key race cleanly, never crash simulator
      if (err && err.code !== 11000) {
        console.warn(`[Commentary] Error for ${matchId}#${seq}:`, err.message);
      }
    }
  });
}

async function getCommentaries(matchId) {
  const rows = await Commentary.find({ matchId, status: 'completed' })
    .sort({ seq: 1 })
    .lean();
  return rows;
}

module.exports = {
  generateCommentaryAsync,
  buildFactualCommentary,
  buildCommentaryPrompt,
  resolveInningsTeams,
  getCommentaries,
};
