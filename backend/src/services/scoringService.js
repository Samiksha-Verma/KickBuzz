const Match = require('../models/Match');
const Ball = require('../models/Ball');
const {
  formatOvers,
  getCurrentOverIndex,
  normalizeExtras,
  getBallDisplayLabel,
} = require('../utils/cricket');

const WICKET_KINDS = ['bowled', 'caught', 'lbw', 'caught behind', 'run out'];

/**
 * Weighted random cricket delivery outcome generator.
 * Includes dot balls, singles, doubles, threes, fours, sixes,
 * wickets, wides, no-balls, byes, and leg-byes.
 */
function generateRandomDelivery() {
  const roll = Math.random() * 100;

  if (roll < 26) {
    return { runsOffBat: 0, extras: {}, wicket: null, label: 'dot' };
  }
  if (roll < 56) {
    return { runsOffBat: 1, extras: {}, wicket: null, label: 'single' };
  }
  if (roll < 69) {
    return { runsOffBat: 2, extras: {}, wicket: null, label: 'double' };
  }
  if (roll < 71) {
    return { runsOffBat: 3, extras: {}, wicket: null, label: 'triple' };
  }
  if (roll < 82) {
    return { runsOffBat: 4, extras: {}, wicket: null, label: 'four' };
  }
  if (roll < 88) {
    return { runsOffBat: 6, extras: {}, wicket: null, label: 'six' };
  }
  if (roll < 92) {
    return {
      runsOffBat: 0,
      extras: {},
      wicket: {
        isWicket: true,
        kind: WICKET_KINDS[Math.floor(Math.random() * WICKET_KINDS.length)],
        playerOut: null, // populated with striker name
      },
      label: 'wicket',
    };
  }
  if (roll < 95) {
    return { runsOffBat: 0, extras: { wide: 1 }, wicket: null, label: 'wide' };
  }
  if (roll < 97) {
    const bat = Math.random() < 0.35 ? 1 : Math.random() < 0.2 ? 4 : 0;
    return { runsOffBat: bat, extras: { noBall: 1 }, wicket: null, label: 'noBall' };
  }
  if (roll < 98.5) {
    return { runsOffBat: 0, extras: { legBye: 1 }, wicket: null, label: 'legBye' };
  }
  return { runsOffBat: 0, extras: { bye: 1 }, wicket: null, label: 'bye' };
}

function getOrCreateBatter(match, name, innings) {
  let stat = match.battingStats.find((b) => b.name === name && b.innings === innings);
  if (!stat) {
    stat = {
      name,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      isOut: false,
      dismissalText: 'not out',
      innings,
    };
    match.battingStats.push(stat);
    stat = match.battingStats[match.battingStats.length - 1];
  }
  return stat;
}

function getOrCreateBowler(match, name, innings) {
  let stat = match.bowlingStats.find((b) => b.name === name && b.innings === innings);
  if (!stat) {
    stat = {
      name,
      legalBalls: 0,
      maidens: 0,
      runsConceded: 0,
      wickets: 0,
      innings,
    };
    match.bowlingStats.push(stat);
    stat = match.bowlingStats[match.bowlingStats.length - 1];
  }
  return stat;
}

function buildBallDescription({ batsman, bowler, runsOffBat, extras, wicket, totalRuns }) {
  if (wicket && wicket.isWicket) {
    return `${bowler} to ${batsman}, OUT (${wicket.kind})! ${wicket.playerOut || batsman} departs.`;
  }
  if (extras.wide > 0) {
    return `${bowler} to ${batsman}, WIDE. ${extras.wide} extra run${extras.wide > 1 ? 's' : ''}.`;
  }
  if (extras.noBall > 0) {
    return `${bowler} to ${batsman}, NO BALL! ${totalRuns} run${totalRuns !== 1 ? 's' : ''} added.`;
  }
  if (extras.legBye > 0) {
    return `${bowler} to ${batsman}, ${extras.legBye} leg bye${extras.legBye > 1 ? 's' : ''}.`;
  }
  if (extras.bye > 0) {
    return `${bowler} to ${batsman}, ${extras.bye} bye${extras.bye > 1 ? 's' : ''}.`;
  }
  if (runsOffBat === 6) return `${bowler} to ${batsman}, SIX! Cleared the boundary.`;
  if (runsOffBat === 4) return `${bowler} to ${batsman}, FOUR! Crisp boundary.`;
  if (runsOffBat === 0) return `${bowler} to ${batsman}, dot ball.`;
  return `${bowler} to ${batsman}, ${runsOffBat} run${runsOffBat > 1 ? 's' : ''}.`;
}

/**
 * Format a persisted Ball Mongoose doc into the exact WebSocket / REST ball event payload.
 */
function formatBallEvent(ballDoc) {
  const b = typeof ballDoc.toObject === 'function' ? ballDoc.toObject() : ballDoc;
  return {
    type: 'ball',
    id: b._id ? String(b._id) : undefined,
    matchId: b.matchId,
    seq: b.seq,
    innings: b.innings,
    over: b.over,
    ballInOver: b.ballInOver,
    overText: b.overText,
    batsman: b.batsman,
    bowler: b.bowler,
    runsOffBat: b.runsOffBat,
    extras: b.extras,
    totalRuns: b.totalRuns,
    isLegal: b.isLegal,
    wicket: b.wicket,
    displayLabel: b.displayLabel,
    scoreAfter: b.scoreAfter,
    wicketsAfter: b.wicketsAfter,
    legalBallsAfter: b.legalBallsAfter,
    description: b.description,
    createdAt: b.createdAt,
  };
}

/**
 * Apply a single delivery to a match, atomically persisting the Ball FIRST,
 * then updating the Match snapshot. If persistence fails, nothing is broadcast.
 *
 * Returns { ballEvent, matchSnapshot, completedOver, inningsCompleted, matchCompleted }.
 */
async function recordDelivery(matchId, customDelivery = null) {
  const match = await Match.findById(matchId);
  if (!match) {
    throw new Error(`Match not found: ${matchId}`);
  }
  if (match.status === 'completed') {
    return { skipped: true, reason: 'Match already completed', matchSnapshot: match.toJSON() };
  }

  // Ensure rosters and currentPlayers are initialized with non-empty arrays
  const battingKey = match.battingTeam || (match.currentInnings === 1 ? 'teamA' : 'teamB');
  const bowlingKey = battingKey === 'teamA' ? 'teamB' : 'teamA';
  const buildFallbackBatters = (teamObj) => {
    const tag = teamObj?.shortName || 'TM';
    return Array.from({ length: 11 }, (_, i) => `${tag} Batter ${i + 1}`);
  };
  const buildFallbackBowlers = (teamObj) => {
    const tag = teamObj?.shortName || 'TM';
    return Array.from({ length: 4 }, (_, i) => `${tag} Bowler ${i + 1}`);
  };

  const battingRoster =
    match.roster && Array.isArray(match.roster[battingKey]) && match.roster[battingKey].length >= 2
      ? match.roster[battingKey]
      : buildFallbackBatters(match[battingKey]);
  const bowlersKey = bowlingKey === 'teamA' ? 'bowlersA' : 'bowlersB';
  const bowlingRoster =
    match.roster && Array.isArray(match.roster[bowlersKey]) && match.roster[bowlersKey].length >= 1
      ? match.roster[bowlersKey]
      : match.roster && Array.isArray(match.roster[bowlingKey]) && match.roster[bowlingKey].length >= 1
      ? match.roster[bowlingKey].slice(-4)
      : buildFallbackBowlers(match[bowlingKey]);

  let striker = match.currentPlayers?.striker || battingRoster[0];
  let nonStriker = match.currentPlayers?.nonStriker || battingRoster[1];
  let bowler = match.currentPlayers?.bowler || bowlingRoster[0];
  let nextBatterIndex = Number.isInteger(match.currentPlayers?.nextBatterIndex)
    ? match.currentPlayers.nextBatterIndex
    : 2;

  const innings = match.currentInnings;
  const overBefore = getCurrentOverIndex(match.legalBalls);
  const ballInOverBefore = (match.legalBalls % 6) + 1;

  const delivery = customDelivery || generateRandomDelivery();
  const runsOffBat = Math.max(0, Math.floor(Number(delivery.runsOffBat) || 0));
  const extras = normalizeExtras(delivery.extras || {});

  // Cricket legal delivery rule:
  // Wides and no-balls do NOT count as legal balls.
  // Byes and leg-byes DO count as legal deliveries.
  const isLegal = extras.wide === 0 && extras.noBall === 0;
  const totalRuns = runsOffBat + extras.total;

  const wicket = delivery.wicket && delivery.wicket.isWicket
    ? {
        isWicket: true,
        kind: delivery.wicket.kind || 'caught',
        playerOut: delivery.wicket.playerOut || striker,
      }
    : {
        isWicket: false,
        kind: null,
        playerOut: null,
      };

  const nextLegalBalls = match.legalBalls + (isLegal ? 1 : 0);
  const nextScore = match.score + totalRuns;
  const nextWickets = match.wickets + (wicket.isWicket ? 1 : 0);
  const overText = formatOvers(nextLegalBalls);
  const displayLabel = getBallDisplayLabel({ runsOffBat, extras, wicket });
  const description = buildBallDescription({
    batsman: striker,
    bowler,
    runsOffBat,
    extras,
    wicket,
    totalRuns,
  });

  // Allocate monotonically increasing seq based on latest persisted Ball or match.lastSeq
  const latestBall = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('seq').lean();
  const highestSeq = Math.max(match.lastSeq || 0, latestBall ? latestBall.seq : 0);
  const nextSeq = highestSeq + 1;

  // STEP 1: Persist Ball FIRST before updating match snapshot or broadcasting
  const ballDoc = await Ball.create({
    matchId,
    seq: nextSeq,
    innings,
    over: overBefore,
    ballInOver: ballInOverBefore,
    batsman: striker,
    bowler,
    runsOffBat,
    extras,
    totalRuns,
    isLegal,
    wicket,
    displayLabel,
    overText,
    scoreAfter: nextScore,
    wicketsAfter: nextWickets,
    legalBallsAfter: nextLegalBalls,
    description,
  });

  // STEP 2: Update batting/bowling stats & match snapshot
  const batterStat = getOrCreateBatter(match, striker, innings);
  if (extras.wide === 0) {
    batterStat.balls += 1;
  }
  batterStat.runs += runsOffBat;
  if (runsOffBat === 4) batterStat.fours += 1;
  if (runsOffBat === 6) batterStat.sixes += 1;
  getOrCreateBatter(match, nonStriker, innings);

  const bowlerStat = getOrCreateBowler(match, bowler, innings);
  if (isLegal) bowlerStat.legalBalls += 1;
  // Byes/leg-byes don't count against bowler runs conceded
  bowlerStat.runsConceded += runsOffBat + extras.wide + extras.noBall;
  if (wicket.isWicket && wicket.kind !== 'run out') {
    bowlerStat.wickets += 1;
  }

  // Handle wicket replacement
  if (wicket.isWicket) {
    batterStat.isOut = true;
    batterStat.dismissalText =
      wicket.kind === 'run out' ? 'run out' : `${wicket.kind} b ${bowler}`;
    match.fallOfWickets.push({
      innings,
      wicketNumber: nextWickets,
      score: nextScore,
      overs: overText,
      playerOut: wicket.playerOut,
    });
    if (nextWickets < 10 && nextBatterIndex < battingRoster.length) {
      striker = battingRoster[nextBatterIndex];
      nextBatterIndex += 1;
      getOrCreateBatter(match, striker, innings);
    }
  } else {
    // Rotate strike on odd runs off bat or odd byes/leg-byes
    const strikeRuns = runsOffBat + extras.bye + extras.legBye;
    if (strikeRuns % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  // Update match core snapshot
  match.status = 'live';
  match.score = nextScore;
  match.wickets = nextWickets;
  match.legalBalls = nextLegalBalls;
  match.lastSeq = nextSeq;
  match.lastBallAt = ballDoc.createdAt || new Date();
  match[battingKey].score = nextScore;
  match[battingKey].wickets = nextWickets;
  match[battingKey].legalBalls = nextLegalBalls;

  // Check if an over just completed
  const completedOver = isLegal && nextLegalBalls > 0 && nextLegalBalls % 6 === 0 ? overBefore : null;
  if (completedOver !== null) {
    // Swap strike at end of over
    [striker, nonStriker] = [nonStriker, striker];
    // Rotate bowler
    const bowlerIdx = bowlingRoster.indexOf(bowler);
    bowler = bowlingRoster[(bowlerIdx + 1) % bowlingRoster.length];
    getOrCreateBowler(match, bowler, innings);
  }

  // Check innings / match completion
  const maxLegalBalls = (match.maxOvers || 20) * 6;
  const targetChased = innings === 2 && match.target !== null && nextScore >= match.target;
  const inningsEnded = nextWickets >= 10 || nextLegalBalls >= maxLegalBalls || targetChased;

  let inningsCompleted = null;
  let matchCompleted = false;

  if (inningsEnded) {
    inningsCompleted = innings;
    if (innings === 1) {
      // Transition cleanly to 2nd innings
      match.target = nextScore + 1;
      match.currentInnings = 2;
      match.battingTeam = battingKey === 'teamA' ? 'teamB' : 'teamA';
      match.score = 0;
      match.wickets = 0;
      match.legalBalls = 0;

      const nextBatKey = match.battingTeam;
      const nextBowlKey = nextBatKey === 'teamA' ? 'teamB' : 'teamA';
      const nextBowlersKey = nextBowlKey === 'teamA' ? 'bowlersA' : 'bowlersB';
      const nextBatRoster =
        Array.isArray(match.roster?.[nextBatKey]) && match.roster[nextBatKey].length >= 2
          ? match.roster[nextBatKey]
          : buildFallbackBatters(match[nextBatKey]);
      const nextBowlRoster =
        Array.isArray(match.roster?.[nextBowlersKey]) && match.roster[nextBowlersKey].length >= 1
          ? match.roster[nextBowlersKey]
          : Array.isArray(match.roster?.[nextBowlKey]) && match.roster[nextBowlKey].length >= 1
          ? match.roster[nextBowlKey].slice(-4)
          : buildFallbackBowlers(match[nextBowlKey]);

      striker = nextBatRoster[0];
      nonStriker = nextBatRoster[1];
      bowler = nextBowlRoster[0];
      nextBatterIndex = 2;
      getOrCreateBatter(match, striker, 2);
      getOrCreateBatter(match, nonStriker, 2);
      getOrCreateBowler(match, bowler, 2);
    } else {
      // Match finished!
      match.status = 'completed';
      match.simulatorStatus = 'stopped';
      matchCompleted = true;
      const teamA = match.teamA;
      const teamB = match.teamB;
      if (targetChased) {
        const wicketsLeft = 10 - nextWickets;
        const winner = match[battingKey].name;
        const ballsLeft = maxLegalBalls - nextLegalBalls;
        match.resultText = `${winner} won by ${wicketsLeft} wicket${wicketsLeft !== 1 ? 's' : ''} (${ballsLeft} ball${ballsLeft !== 1 ? 's' : ''} remaining)`;
      } else if (teamA.score === teamB.score) {
        match.resultText = 'Match Tied';
      } else {
        const winner = teamA.score > teamB.score ? teamA : teamB;
        const margin = Math.abs(teamA.score - teamB.score);
        match.resultText = `${winner.name} won by ${margin} run${margin !== 1 ? 's' : ''}`;
      }
    }
  }

  match.currentPlayers = {
    striker,
    nonStriker,
    bowler,
    nextBatterIndex,
  };

  match.markModified('battingStats');
  match.markModified('bowlingStats');
  match.markModified('fallOfWickets');
  match.markModified('teamA');
  match.markModified('teamB');
  match.markModified('currentPlayers');

  await match.save();

  return {
    ballEvent: formatBallEvent(ballDoc),
    matchSnapshot: match.toJSON(),
    completedOver,
    completedOverInnings: innings,
    inningsCompleted,
    matchCompleted,
  };
}

module.exports = {
  generateRandomDelivery,
  recordDelivery,
  formatBallEvent,
};
