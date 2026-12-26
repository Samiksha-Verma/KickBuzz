const Commentary = require('../models/Commentary');
const Ball = require('../models/Ball');
const gemini = require('./geminiService');
const { formatOvers } = require('../utils/cricket');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');

// Coalesces concurrent over-wise AI commentary requests so the same over is never called twice
const inFlightOvers = new Map();

/**
 * Resolve exact batting and bowling teams for a specific ballEvent's innings.
 * Handles Innings 1 final ball after snapshot flipped to Innings 2, and swapped toss order.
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
 * Build strictly grounded single-ball commentary prompt for Gemini.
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
 * Deterministic, fact-only varied commentary templates derived strictly from
 * persisted ball facts. Always labeled `source: 'fallback'` (never faked as Gemini).
 */
function buildFactualCommentary(ballEvent, matchSnapshot) {
  const overLabel = ballEvent.overText || formatOvers(ballEvent.legalBallsAfter);
  const scoreLabel = `${ballEvent.scoreAfter}/${ballEvent.wicketsAfter}`;
  const { battingTeam } = resolveInningsTeams(ballEvent, matchSnapshot);
  const teamShort = battingTeam.shortName || battingTeam.name || '';
  const scoreWithTeam = `${teamShort ? teamShort + ' ' : ''}${scoreLabel}`;
  const batter = ballEvent.batsman || 'Batter';
  const bowler = ballEvent.bowler || 'Bowler';
  const pick = (arr) => arr[Math.abs(Number(ballEvent.seq) || 0) % arr.length];

  if (ballEvent.wicket && ballEvent.wicket.isWicket) {
    const out = ballEvent.wicket.playerOut || batter;
    const kind = ballEvent.wicket.kind || 'out';
    return pick([
      `${overLabel}: WICKET! ${out} is out (${kind}) off ${bowler}. ${scoreWithTeam}.`,
      `${overLabel}: OUT! ${bowler} dismisses ${out} (${kind}). ${scoreWithTeam}.`,
      `${overLabel}: Breakthrough! ${out} departs (${kind}) to ${bowler}. ${scoreWithTeam}.`,
    ]);
  }
  if (ballEvent.extras?.wide > 0) {
    const w = ballEvent.extras.wide;
    return pick([
      `${overLabel}: Wide ball from ${bowler}. ${w} extra added, ${scoreWithTeam}.`,
      `${overLabel}: Down the line, called wide by ${bowler} (+${w}). ${scoreWithTeam}.`,
    ]);
  }
  if (ballEvent.extras?.noBall > 0) {
    const r = ballEvent.totalRuns;
    return `${overLabel}: No ball by ${bowler}, ${r} run${r !== 1 ? 's' : ''} added. ${scoreWithTeam}.`;
  }
  if (ballEvent.extras?.legBye > 0) {
    const lb = ballEvent.extras.legBye;
    return `${overLabel}: ${lb} leg bye${lb > 1 ? 's' : ''} taken. ${scoreWithTeam}.`;
  }
  if (ballEvent.extras?.bye > 0) {
    const b = ballEvent.extras.bye;
    return `${overLabel}: ${b} bye${b > 1 ? 's' : ''} added. ${scoreWithTeam}.`;
  }
  if (ballEvent.runsOffBat === 6) {
    return pick([
      `${overLabel}: SIX! ${batter} launches ${bowler} over the ropes. ${scoreWithTeam}.`,
      `${overLabel}: MAXIMUM! Six runs for ${batter} off ${bowler}. ${scoreWithTeam}.`,
      `${overLabel}: Huge SIX by ${batter} against ${bowler}. ${scoreWithTeam}.`,
    ]);
  }
  if (ballEvent.runsOffBat === 4) {
    return pick([
      `${overLabel}: FOUR! ${batter} finds the fence off ${bowler}. ${scoreWithTeam}.`,
      `${overLabel}: Boundary! Four runs to ${batter} off ${bowler}. ${scoreWithTeam}.`,
      `${overLabel}: Crisp FOUR from ${batter} against ${bowler}. ${scoreWithTeam}.`,
    ]);
  }
  if (ballEvent.runsOffBat === 0) {
    return pick([
      `${overLabel}: Dot ball. Tight delivery from ${bowler} to ${batter}. ${scoreWithTeam}.`,
      `${overLabel}: No run. ${bowler} keeps ${batter} quiet. ${scoreWithTeam}.`,
      `${overLabel}: Scoreless delivery from ${bowler} to ${batter}. ${scoreWithTeam}.`,
    ]);
  }
  const r = ballEvent.runsOffBat;
  return pick([
    `${overLabel}: ${batter} takes ${r} run${r > 1 ? 's' : ''} off ${bowler}. ${scoreWithTeam}.`,
    `${overLabel}: ${r} run${r > 1 ? 's' : ''} added by ${batter} facing ${bowler}. ${scoreWithTeam}.`,
    `${overLabel}: Rotated for ${r} run${r > 1 ? 's' : ''}, ${batter} off ${bowler}. ${scoreWithTeam}.`,
  ]);
}

/**
 * Validate a Gemini-generated commentary line against actual persisted ball data.
 * Rejects empty lines, team swaps, score mismatches, or missing wicket honesty.
 */
function validateCommentaryLine(text, ballEvent, matchSnapshot) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  if (!line || line.length < 8 || line.length > 220) return false;

  const { bowlingTeam } = resolveInningsTeams(ballEvent, matchSnapshot);
  const scoreStr = `${ballEvent.scoreAfter}/${ballEvent.wicketsAfter}`;

  // Reject if the line attributes the batting score directly to the bowling team shortName/name
  const bowlShort = bowlingTeam.shortName;
  const bowlName = bowlingTeam.name;
  const escapedScore = scoreStr.replace('/', '\\/');
  if (bowlShort && new RegExp(`\\b${bowlShort}\\s+${escapedScore}\\b`, 'i').test(line)) {
    return false;
  }
  if (bowlName && new RegExp(`\\b${bowlName}\\s+${escapedScore}\\b`, 'i').test(line)) {
    return false;
  }

  // Reject invented X/Y score claims that don't match this ball's scoreAfter/wicketsAfter
  const scoreMatches = line.match(/\b\d{1,3}\/\d{1,2}\b/g) || [];
  for (const sm of scoreMatches) {
    if (sm !== scoreStr) return false;
  }

  // Wicket honesty check
  if (ballEvent.wicket?.isWicket && !/(wicket|out|dismiss|depart|gone|falls|strikes)/i.test(line)) {
    return false;
  }
  if (!ballEvent.wicket?.isWicket && /\b(wicket|bowled him|caught out|run out)\b/i.test(line)) {
    return false;
  }

  return true;
}

/**
 * Build a single batched prompt covering all deliveries in a completed over.
 * Uses 1 Gemini call per over instead of 6–8 calls per over (cuts quota usage ~85%).
 */
function buildOverCommentaryPrompt(overBalls, matchSnapshot) {
  const sample = overBalls[0];
  const teams = resolveInningsTeams(sample, matchSnapshot);
  const ballFacts = overBalls.map((b) => ({
    seq: b.seq,
    over: b.overText,
    batter: b.batsman,
    bowler: b.bowler,
    runsOffBat: b.runsOffBat,
    totalRuns: b.totalRuns,
    extras: b.extras,
    wicket: b.wicket?.isWicket ? b.wicket : null,
    scoreAfter: `${b.scoreAfter}/${b.wicketsAfter}`,
  }));

  return [
    'Write EXACTLY ONE short cricket commentary line (under 20 words) for each ball below.',
    'STRICT RULES:',
    '- Return STRICT JSON ONLY mapping string seq to string commentary line: {"<seq>":"<line>"}',
    `- BATTING team: "${teams.battingTeam.name}" (${teams.battingTeam.shortName}).`,
    `- BOWLING team: "${teams.bowlingTeam.name}" (${teams.bowlingTeam.shortName}).`,
    '- Use ONLY the facts provided. Do NOT invent shots, speeds, players, or numbers.',
    '- NEVER swap batting and bowling teams.',
    `Balls: ${JSON.stringify(ballFacts)}`,
  ].join('\n');
}

/**
 * Upgrade a completed over's commentary lines using ONE batched Gemini request.
 * Safely skipped if Gemini circuit is open/unconfigured, and deduplicated per over.
 */
async function generateOverCommentaryBatch(matchId, cycle, innings, over, matchSnapshot) {
  if (!gemini.isConfigured() || !gemini.isAvailable()) return { skipped: true, reason: 'ai_unavailable' };
  const key = `${matchId}:${cycle}:${innings}:${over}`;
  if (inFlightOvers.has(key)) {
    return inFlightOvers.get(key);
  }

  const task = (async () => {
    const cycleFilter =
      cycle === 1 ? { $or: [{ cycle: 1 }, { cycle: { $exists: false } }] } : { cycle };
    const overBalls = await Ball.find({ matchId, innings, over, ...cycleFilter })
      .sort({ seq: 1 })
      .lean();
    if (overBalls.length === 0) return { skipped: true, reason: 'no_balls' };

    const prompt = buildOverCommentaryPrompt(overBalls, matchSnapshot);
    let raw;
    try {
      raw = await gemini.generateText(prompt, { timeoutMs: 9000, temperature: 0.35, maxRetries: 0 });
    } catch (err) {
      console.warn(`[Commentary] Over-wise Gemini skipped for ${key}: ${err.message}`);
      return { skipped: true, reason: err.message };
    }

    const matchJson = raw.match(/\{[\s\S]*\}/);
    if (!matchJson) return { skipped: true, reason: 'invalid_json' };

    let parsed;
    try {
      parsed = JSON.parse(matchJson[0]);
    } catch {
      return { skipped: true, reason: 'json_parse_error' };
    }

    let upgraded = 0;
    for (const ball of overBalls) {
      const candidate = parsed[String(ball.seq)];
      if (!validateCommentaryLine(candidate, ball, matchSnapshot)) continue;
      const cleanLine = String(candidate).replace(/\s+/g, ' ').trim();
      const saved = await Commentary.findOneAndUpdate(
        { matchId, seq: ball.seq },
        { $set: { text: cleanLine, status: 'completed', source: 'gemini' } },
        { upsert: true, new: true }
      );
      matchSubscriptions.broadcast(matchId, {
        type: 'commentary',
        matchId,
        seq: ball.seq,
        text: saved.text,
        source: saved.source,
        createdAt: saved.createdAt,
      });
      upgraded += 1;
    }
    return { upgraded, totalBalls: overBalls.length };
  })();

  inFlightOvers.set(key, task);
  try {
    return await task;
  } finally {
    inFlightOvers.delete(key);
  }
}

/**
 * Trigger immediate, non-blocking factual commentary for a persisted ball,
 * keeping the architecture ready for over-wise Gemini batch upgrades whenever
 * Gemini quota/circuit is available (never blocks scoring or wastes 429 quota).
 */
function generateCommentaryAsync(ballEvent, matchSnapshot) {
  setImmediate(async () => {
    const matchId = ballEvent.matchId;
    const seq = ballEvent.seq;
    try {
      const existing = await Commentary.findOne({ matchId, seq }).lean();
      if (existing && existing.status === 'completed') return;

      // Always persist & broadcast immediate factual commentary first so users never wait for AI
      const fallbackText = buildFactualCommentary(ballEvent, matchSnapshot);
      const saved = await Commentary.findOneAndUpdate(
        { matchId, seq },
        {
          $setOnInsert: {
            matchId,
            seq,
            text: fallbackText,
            status: 'completed',
            source: 'fallback',
          },
        },
        { upsert: true, new: true }
      );

      matchSubscriptions.broadcast(matchId, {
        type: 'commentary',
        matchId,
        seq,
        text: saved.text,
        source: saved.source,
        createdAt: saved.createdAt,
      });

      // Upgrade the completed over in ONE batched AI call ONLY when Gemini is available
      const overJustCompleted =
        ballEvent.isLegal &&
        ballEvent.legalBallsAfter > 0 &&
        ballEvent.legalBallsAfter % 6 === 0;
      if (overJustCompleted && gemini.isConfigured() && gemini.isAvailable()) {
        const cycle = ballEvent.cycle || matchSnapshot?.currentCycle || 1;
        await generateOverCommentaryBatch(
          matchId,
          cycle,
          ballEvent.innings,
          ballEvent.over,
          matchSnapshot
        );
      }
    } catch (err) {
      if (err && err.code !== 11000) {
        console.warn(`[Commentary] Error for ${matchId}#${seq}:`, err.message);
      }
    }
  });
}

/**
 * Fetch completed commentaries with optional incremental `since` cursor and `limit`.
 */
async function getCommentaries(matchId, { since = 0, limit = null } = {}) {
  const query = { matchId, status: 'completed' };
  const safeSince = Number.isInteger(since) && since > 0 ? since : 0;
  if (safeSince > 0) {
    query.seq = { $gt: safeSince };
  }
  let q = Commentary.find(query).sort({ seq: 1 });
  if (Number.isInteger(limit) && limit > 0) {
    q = q.limit(Math.min(1000, limit));
  }
  return q.lean();
}

module.exports = {
  generateCommentaryAsync,
  generateOverCommentaryBatch,
  buildFactualCommentary,
  buildCommentaryPrompt,
  buildOverCommentaryPrompt,
  validateCommentaryLine,
  resolveInningsTeams,
  getCommentaries,
};
