const Commentary = require('../models/Commentary');
const gemini = require('./geminiService');
const { formatOvers } = require('../utils/cricket');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');

/**
 * Deterministic factual fallback commentary derived ONLY from persisted ball facts.
 */
function buildFactualCommentary(ballEvent, matchSnapshot) {
  const overLabel = ballEvent.overText || formatOvers(ballEvent.legalBallsAfter);
  const scoreLabel = `${ballEvent.scoreAfter}/${ballEvent.wicketsAfter}`;
  if (ballEvent.wicket && ballEvent.wicket.isWicket) {
    return `${overLabel}: WICKET! ${ballEvent.wicket.playerOut || ballEvent.batsman} is out (${ballEvent.wicket.kind}) off ${ballEvent.bowler}. Score moves to ${scoreLabel}.`;
  }
  if (ballEvent.extras?.wide > 0) {
    return `${overLabel}: Wide ball from ${ballEvent.bowler}. ${ballEvent.extras.wide} extra added, score is ${scoreLabel}.`;
  }
  if (ballEvent.extras?.noBall > 0) {
    return `${overLabel}: No ball by ${ballEvent.bowler}, ${ballEvent.totalRuns} run${ballEvent.totalRuns !== 1 ? 's' : ''} added. Score ${scoreLabel}.`;
  }
  if (ballEvent.extras?.legBye > 0) {
    return `${overLabel}: ${ballEvent.extras.legBye} leg bye${ballEvent.extras.legBye > 1 ? 's' : ''} taken. Score ${scoreLabel}.`;
  }
  if (ballEvent.extras?.bye > 0) {
    return `${overLabel}: ${ballEvent.extras.bye} bye${ballEvent.extras.bye > 1 ? 's' : ''} added. Score ${scoreLabel}.`;
  }
  if (ballEvent.runsOffBat === 6) {
    return `${overLabel}: SIX! ${ballEvent.batsman} launches ${ballEvent.bowler} over the ropes. Score ${scoreLabel}.`;
  }
  if (ballEvent.runsOffBat === 4) {
    return `${overLabel}: FOUR! ${ballEvent.batsman} finds the fence off ${ballEvent.bowler}. Score ${scoreLabel}.`;
  }
  if (ballEvent.runsOffBat === 0) {
    return `${overLabel}: Dot ball. Tight delivery from ${ballEvent.bowler} to ${ballEvent.batsman}. Score ${scoreLabel}.`;
  }
  const teamShort = matchSnapshot?.teamA?.shortName || '';
  return `${overLabel}: ${ballEvent.batsman} takes ${ballEvent.runsOffBat} run${ballEvent.runsOffBat > 1 ? 's' : ''} off ${ballEvent.bowler}. ${teamShort ? teamShort + ' ' : ''}${scoreLabel}.`;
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
          const facts = {
            match: matchSnapshot?.name || matchId,
            innings: ballEvent.innings,
            over: ballEvent.overText,
            batsman: ballEvent.batsman,
            bowler: ballEvent.bowler,
            runsOffBat: ballEvent.runsOffBat,
            extras: ballEvent.extras,
            totalRuns: ballEvent.totalRuns,
            isLegal: ballEvent.isLegal,
            wicket: ballEvent.wicket,
            scoreAfter: `${ballEvent.scoreAfter}/${ballEvent.wicketsAfter}`,
          };

          const prompt = [
            'Write EXACTLY ONE short, crisp cricket commentary line (under 22 words) for this delivery.',
            'STRICT RULE: Use ONLY the facts below. Do NOT invent shots, speeds, players, or numbers not present in the facts.',
            `Facts: ${JSON.stringify(facts)}`,
          ].join('\n');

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
  getCommentaries,
};
