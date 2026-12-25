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
    cycle: b.cycle || 1,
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
 * Per-match in-process async mutex so concurrent delivery calls for the same match
 * are strictly serialized and cannot race on sequence allocation or innings limits.
 * Cross-process concurrency is additionally guarded by unique (matchId, seq) on Ball
 * and conditional atomic Match.findOneAndUpdate filters.
 */
const matchLocks = new Map();

function withMatchLock(matchId, fn) {
  const prev = matchLocks.get(matchId) || Promise.resolve();
  const next = prev.then(fn, fn);
  // Keep chain alive without unhandled rejections, and clean up when tail settles
  const tail = next.catch(() => {});
  matchLocks.set(matchId, tail);
  tail.finally(() => {
    if (matchLocks.get(matchId) === tail) {
      matchLocks.delete(matchId);
    }
  });
  return next;
}

function buildFallbackBatters(teamObj) {
  const tag = teamObj?.shortName || 'TM';
  return Array.from({ length: 11 }, (_, i) => `${tag} Batter ${i + 1}`);
}

function buildFallbackBowlers(teamObj) {
  const tag = teamObj?.shortName || 'TM';
  return Array.from({ length: 4 }, (_, i) => `${tag} Bowler ${i + 1}`);
}

function computeMatchResultText(match, battingKey, nextWickets, nextLegalBalls, maxLegalBalls, targetChased) {
  const teamA = match.teamA;
  const teamB = match.teamB;
  if (targetChased) {
    const wicketsLeft = Math.max(0, 10 - nextWickets);
    const winner = match[battingKey].name;
    const ballsLeft = Math.max(0, maxLegalBalls - nextLegalBalls);
    return `${winner} won by ${wicketsLeft} wicket${wicketsLeft !== 1 ? 's' : ''} (${ballsLeft} ball${ballsLeft !== 1 ? 's' : ''} remaining)`;
  }
  if (teamA.score === teamB.score) {
    return 'Match Tied';
  }
  const winner = teamA.score > teamB.score ? teamA : teamB;
  const margin = Math.abs(teamA.score - teamB.score);
  return `${winner.name} won by ${margin} run${margin !== 1 ? 's' : ''}`;
}

/**
 * Reconcile a match snapshot if one or more Ball documents exist with seq > match.lastSeq
 * (for example after an abrupt process crash between Ball.create() and Match update on
 * standalone MongoDB where multi-document transactions are unavailable).
 */
async function reconcileMatchSnapshot(matchId) {
  const match = await Match.findById(matchId);
  if (!match) return null;

  const expectedLastSeq = match.lastSeq || 0;
  const orphanBalls = await Ball.find({
    matchId,
    seq: { $gt: expectedLastSeq },
  })
    .sort({ seq: 1 })
    .lean();

  if (orphanBalls.length === 0) {
    return match;
  }

  const maxLegalBalls = (match.maxOvers || 20) * 6;
  let lastSeq = expectedLastSeq;

  for (const ball of orphanBalls) {
    lastSeq = ball.seq;
    if (match.status === 'completed') break;

    const ballInnings = ball.innings;
    if (ballInnings !== match.currentInnings) continue;

    const battingKey = match.battingTeam || (match.currentInnings === 1 ? 'teamA' : 'teamB');
    const bowlingKey = battingKey === 'teamA' ? 'teamB' : 'teamA';

    match.status = 'live';
    match.score = ball.scoreAfter;
    match.wickets = ball.wicketsAfter;
    match.legalBalls = ball.legalBallsAfter;
    match.lastSeq = ball.seq;
    match.lastBallAt = ball.createdAt || new Date();
    match[battingKey].score = ball.scoreAfter;
    match[battingKey].wickets = ball.wicketsAfter;
    match[battingKey].legalBalls = ball.legalBallsAfter;

    const targetChased =
      ballInnings === 2 && match.target !== null && match.score >= match.target;
    const inningsEnded =
      match.wickets >= 10 || match.legalBalls >= maxLegalBalls || targetChased;

    if (inningsEnded) {
      if (ballInnings === 1) {
        match.target = match.score + 1;
        match.currentInnings = 2;
        match.battingTeam = bowlingKey;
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
            : buildFallbackBowlers(match[nextBowlKey]);
        match.currentPlayers = {
          striker: nextBatRoster[0],
          nonStriker: nextBatRoster[1],
          bowler: nextBowlRoster[0],
          nextBatterIndex: 2,
        };
      } else {
        match.status = 'completed';
        match.simulatorStatus = 'stopped';
        match.resultText = computeMatchResultText(
          match,
          battingKey,
          match.wickets,
          match.legalBalls,
          maxLegalBalls,
          targetChased
        );
      }
    }
  }

  match.lastSeq = Math.max(match.lastSeq || 0, lastSeq);
  const patch = {
    status: match.status,
    simulatorStatus: match.simulatorStatus,
    currentInnings: match.currentInnings,
    battingTeam: match.battingTeam,
    score: match.score,
    wickets: match.wickets,
    legalBalls: match.legalBalls,
    target: match.target,
    resultText: match.resultText,
    lastSeq: match.lastSeq,
    lastBallAt: match.lastBallAt,
    teamA: match.teamA,
    teamB: match.teamB,
    currentPlayers: match.currentPlayers,
  };

  const reconciled = await Match.findOneAndUpdate(
    { _id: matchId, lastSeq: expectedLastSeq },
    { $set: patch },
    { new: true }
  );

  return reconciled || (await Match.findById(matchId));
}

/**
 * Apply a single delivery to a match.
 * Standalone-MongoDB-safe atomic guarantee:
 *  - Serialized per match via in-process mutex.
 *  - Reconciles any orphan persisted Ball(s) before applying the next delivery.
 *  - Strictly rejects legal AND illegal deliveries once maxOvers * 6 legal balls,
 *    10 wickets, or target chase is reached.
 *  - Persists Ball FIRST (unique (matchId, seq)), then conditionally updates Match
 *    via findOneAndUpdate guarded on lastSeq, currentInnings, status, legalBalls,
 *    wickets, and target.
 *  - Rolls back (deletes) the newly created Ball document if the conditional Match
 *    update conflicts or throws an error so Ball and Match stay consistent.
 *
 * Returns { ballEvent, matchSnapshot, completedOver, inningsCompleted, matchCompleted }
 * or { skipped: true, rejected: true, reason, matchSnapshot }.
 */
async function recordDeliveryInternal(matchId, customDelivery = null) {
  let match = await Match.findById(matchId);
  if (!match) {
    throw new Error(`Match not found: ${matchId}`);
  }

  // Reconcile if a prior process died between Ball.create() and Match update
  const latestBallCheck = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('seq').lean();
  if (latestBallCheck && latestBallCheck.seq > (match.lastSeq || 0)) {
    match = await reconcileMatchSnapshot(matchId);
    if (!match) {
      throw new Error(`Match not found: ${matchId}`);
    }
  }

  if (match.status === 'completed') {
    return {
      skipped: true,
      rejected: true,
      reason: 'Match already completed',
      matchSnapshot: match.toJSON(),
    };
  }

  const maxLegalBalls = (match.maxOvers || 20) * 6;
  const innings = match.currentInnings;
  const battingKey = match.battingTeam || (innings === 1 ? 'teamA' : 'teamB');
  const bowlingKey = battingKey === 'teamA' ? 'teamB' : 'teamA';

  // Strict pre-persistence innings completion guard (rejects BOTH legal and Wide/No-Ball deliveries)
  const targetAlreadyChased =
    innings === 2 && match.target !== null && match.target !== undefined && match.score >= match.target;
  const inningsAlreadyComplete =
    match.legalBalls >= maxLegalBalls || match.wickets >= 10 || targetAlreadyChased;

  if (inningsAlreadyComplete) {
    const reason =
      match.wickets >= 10
        ? `Innings ${innings} already complete (10 wickets fallen)`
        : targetAlreadyChased
        ? `Innings ${innings} already complete (target chased)`
        : `Innings ${innings} already complete (maximum ${match.maxOvers || 20} overs / ${maxLegalBalls} legal balls reached)`;

    const expectedLastSeq = match.lastSeq || 0;
    const finalizedPatch = {};
    if (innings === 1) {
      finalizedPatch.target = match.score + 1;
      finalizedPatch.currentInnings = 2;
      finalizedPatch.battingTeam = bowlingKey;
      finalizedPatch.score = 0;
      finalizedPatch.wickets = 0;
      finalizedPatch.legalBalls = 0;
      const nextBowlersKey = battingKey === 'teamA' ? 'bowlersA' : 'bowlersB';
      const nextBatRoster =
        Array.isArray(match.roster?.[bowlingKey]) && match.roster[bowlingKey].length >= 2
          ? match.roster[bowlingKey]
          : buildFallbackBatters(match[bowlingKey]);
      const nextBowlRoster =
        Array.isArray(match.roster?.[nextBowlersKey]) && match.roster[nextBowlersKey].length >= 1
          ? match.roster[nextBowlersKey]
          : buildFallbackBowlers(match[battingKey]);
      finalizedPatch.currentPlayers = {
        striker: nextBatRoster[0],
        nonStriker: nextBatRoster[1],
        bowler: nextBowlRoster[0],
        nextBatterIndex: 2,
      };
    } else {
      finalizedPatch.status = 'completed';
      finalizedPatch.simulatorStatus = 'stopped';
      finalizedPatch.resultText = computeMatchResultText(
        match,
        battingKey,
        match.wickets,
        match.legalBalls,
        maxLegalBalls,
        targetAlreadyChased
      );
    }

    const updatedMatch = await Match.findOneAndUpdate(
      { _id: matchId, status: { $ne: 'completed' }, currentInnings: innings, lastSeq: expectedLastSeq },
      { $set: finalizedPatch },
      { new: true }
    );

    return {
      skipped: true,
      rejected: true,
      reason,
      inningsCompleted: innings,
      matchCompleted: innings === 2,
      matchSnapshot: (updatedMatch || match).toJSON(),
    };
  }

  // Ensure rosters and currentPlayers are initialized with non-empty arrays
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
  const nextWickets = Math.min(10, match.wickets + (wicket.isWicket ? 1 : 0));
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

  const expectedLastSeq = match.lastSeq || 0;
  const nextSeq = expectedLastSeq + 1;

  // STEP 1: Persist Ball FIRST before updating match snapshot or broadcasting.
  // Unique (matchId, seq) index guarantees no duplicate sequence numbers across processes.
  const ballDoc = await Ball.create({
    matchId,
    cycle: match.currentCycle || 1,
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

  // STEP 2: Compute updated batting/bowling stats & match snapshot in memory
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
  const targetChased =
    innings === 2 && match.target !== null && match.target !== undefined && nextScore >= match.target;
  const inningsEnded = nextWickets >= 10 || nextLegalBalls >= maxLegalBalls || targetChased;

  let inningsCompleted = null;
  let matchCompleted = false;

  if (inningsEnded) {
    inningsCompleted = innings;
    if (innings === 1) {
      // Transition cleanly to 2nd innings
      match.target = nextScore + 1;
      match.currentInnings = 2;
      match.battingTeam = bowlingKey;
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
      match.resultText = computeMatchResultText(
        match,
        battingKey,
        nextWickets,
        nextLegalBalls,
        maxLegalBalls,
        targetChased
      );
    }
  }

  match.currentPlayers = {
    striker,
    nonStriker,
    bowler,
    nextBatterIndex,
  };

  // Validate schema BEFORE atomic conditional update so invalid payloads rollback cleanly
  const updatePayload = {
    status: match.status,
    simulatorStatus: match.simulatorStatus,
    currentInnings: match.currentInnings,
    battingTeam: match.battingTeam,
    score: match.score,
    wickets: match.wickets,
    legalBalls: match.legalBalls,
    target: match.target,
    resultText: match.resultText,
    lastSeq: match.lastSeq,
    lastBallAt: match.lastBallAt,
    teamA: match.teamA,
    teamB: match.teamB,
    currentPlayers: match.currentPlayers,
    battingStats: match.battingStats,
    bowlingStats: match.bowlingStats,
    fallOfWickets: match.fallOfWickets,
  };

  // STEP 3: Conditional atomic Match update (guards against concurrent races & over-limit writes)
  const condition = {
    _id: matchId,
    status: { $ne: 'completed' },
    currentInnings: innings,
    lastSeq: expectedLastSeq,
    legalBalls: { $lt: maxLegalBalls },
    wickets: { $lt: 10 },
  };
  if (innings === 2 && match.target !== null && match.target !== undefined) {
    condition.score = { $lt: match.target };
  }

  let updatedMatch;
  try {
    updatedMatch = await Match.findOneAndUpdate(
      condition,
      { $set: updatePayload },
      { new: true, runValidators: true }
    );
  } catch (err) {
    // Rollback Ball document so Ball and Match never diverge on write failure
    await Ball.deleteOne({ _id: ballDoc._id }).catch(() => {});
    throw err;
  }

  if (!updatedMatch) {
    // Conditional update lost a race or innings was already completed; rollback orphan Ball
    await Ball.deleteOne({ _id: ballDoc._id }).catch(() => {});
    const fresh = await Match.findById(matchId);
    return {
      skipped: true,
      rejected: true,
      reason: 'Concurrent update conflict or innings already completed',
      matchSnapshot: fresh ? fresh.toJSON() : null,
    };
  }

  return {
    ballEvent: formatBallEvent(ballDoc),
    matchSnapshot: updatedMatch.toJSON(),
    completedOver,
    completedOverInnings: innings,
    inningsCompleted,
    matchCompleted,
  };
}

async function recordDelivery(matchId, customDelivery = null) {
  return withMatchLock(matchId, () => recordDeliveryInternal(matchId, customDelivery));
}

module.exports = {
  generateRandomDelivery,
  recordDelivery,
  reconcileMatchSnapshot,
  formatBallEvent,
};
